import type { UploadedFile } from "@taskboard/client";
import { cleanFileName } from "@taskboard/core/browser";
import { isApiError } from "../api/client";
import { randomId } from "../api/ownEvents";
import type { Anchor } from "./linkPlace";

/**
 * The uploads of this tab. They run on whatever is on screen: each knows the workspace, the task and the
 * field it belongs to from the start, and nothing here ever asks what is open now.
 */

/** Where a file goes: to the task itself, or as a link into one of its texts. */
export type UploadPlace = "task" | "notes" | "comment" | `edit:${string}`;

export type UploadState =
  | "waiting"
  | "uploading"
  /** All of it is sent; the server stores it and makes the small image, or the link is being saved. */
  | "finishing"
  | "failed"
  | "unreadable"
  | "too_large"
  | "workspace_full"
  | "disk_full"
  | "off"
  | "offline"
  /** The page was loaded again meanwhile, and a browser does not keep the file. */
  | "interrupted";

export type Upload = {
  id: string;
  /** The key of the workspace's scope. */
  scope: string;
  taskId: string;
  /** What the task is called, such as WEB-12. */
  task: string;
  place: UploadPlace;
  name: string;
  size: number;
  isImage: boolean;
  /** Where the link goes in the description. Follows the text without telling anybody: no one shows it. */
  anchor?: Anchor;
  state: UploadState;
  /** The file on the server, while its link or its place on the task is not settled yet. */
  done: UploadedFile | null;
  /** The limit a file was too large for, when the server said so. */
  maxBytes: number | null;
  /** Goes with every try, so a file that did arrive is not stored again. */
  key: string;
};

export type NewUpload = Pick<Upload, "scope" | "taskId" | "task" | "place"> & { file: File; anchor?: Anchor };

export type UploadDeps = {
  send: (
    upload: Upload,
    file: File,
    options: { signal: AbortSignal; onProgress: (sent: number, total: number) => void },
  ) => Promise<UploadedFile>;
  /** Puts what was uploaded where it belongs. Fails while the server cannot be reached. */
  settle: (upload: Upload, done: UploadedFile) => Promise<void>;
  /** An upload that was cancelled may have arrived all the same. */
  cancelled: (upload: Upload) => void;
  /** Whether the server answers at all. */
  isReachable: () => Promise<boolean>;
  /** Waits while nobody is known to be signed in; `isOver` says that the server refused for that reason. */
  whenSignedIn: (isOver: boolean) => Promise<void>;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
};

/** What a pane sends at once, and the whole tab: the server takes no more than 4 of one person. */
export const MAX_PER_TASK = 2;
export const MAX_AT_ONCE = 4;
const BUSY_MS = 3_000;
const PROBE_MS = [2_000, 5_000, 10_000, 20_000];
/** The server answers, but every try breaks off: something in between does not let the file through. */
const MAX_BREAKS = 3;
const STORE = "taskboard-uploads";

const RUNNING = new Set<UploadState>(["uploading", "finishing"]);
/** States that go on by themselves. */
export const isActive = ({ state }: Pick<Upload, "state">) =>
  RUNNING.has(state) || state === "waiting" || state === "offline";

export type Failure =
  | { state: "failed" | "too_large" | "workspace_full" | "disk_full" | "off"; maxBytes?: number }
  | { state: "offline" | "busy" | "signed_out" | "new_key" };

/** What an upload that did not work out calls for. */
export function failureOf(error: unknown): Failure {
  if (!isApiError(error)) return { state: "failed" };
  const { status, code, details } = error;
  if (status === 0) return { state: "offline" };
  if (status === 401) return { state: "signed_out" };
  if (code === "files_off") return { state: "off" };
  // Too many at once, or too much in a short time.
  if (status === 429) return { state: "busy" };
  if (status === 507) return { state: "disk_full" };
  if (status === 413) {
    // One code for both; only the limit of a single file comes with its size. Something in front of the
    // server may refuse as well, and says nothing about why.
    const maxBytes = (details as { maxBytes?: unknown } | null | undefined)?.maxBytes;
    if (typeof maxBytes === "number") return { state: "too_large", maxBytes };
    return { state: code === "too_large" ? "workspace_full" : "too_large" };
  }
  if (code === "idempotency_conflict" || code === "idempotency_gone") return { state: "new_key" };
  // The gateway in front of a server that is starting again.
  if (status === 502 || status === 504) return { state: "offline" };
  return { state: "failed" };
}

type Work = { file: File | null; abort: AbortController | null; breaks: number; notBefore: number };

export class UploadQueue {
  private list: readonly Upload[] = [];
  private readonly work = new Map<string, Work>();
  private readonly listeners = new Set<() => void>();
  /** How much is sent, from 0 to 1. Apart from the list, which would change many times a second. */
  private readonly sent = new Map<string, number>();
  private readonly sentListeners = new Set<() => void>();
  private readonly finishedListeners = new Set<(upload: Upload) => void>();
  private probe: ReturnType<typeof setTimeout> | undefined;
  private probes = 0;

  constructor(private readonly deps: UploadDeps) {
    this.list = this.load();
  }

  all = (): readonly Upload[] => this.list;
  find = (id: string): Upload | undefined => this.list.find((upload) => upload.id === id);

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  sentOf = (id: string): number => this.sent.get(id) ?? 0;

  subscribeSent = (listener: () => void): (() => void) => {
    this.sentListeners.add(listener);
    return () => {
      this.sentListeners.delete(listener);
    };
  };

  /** Runs `listener` for each file that is where it belongs, and not for one that was cancelled. */
  onFinished = (listener: (upload: Upload) => void): (() => void) => {
    this.finishedListeners.add(listener);
    return () => {
      this.finishedListeners.delete(listener);
    };
  };

  /** Takes files for one place, in the order they were chosen. */
  add(files: readonly NewUpload[], maxBytes: number | null): Upload[] {
    const added = files.map(({ file, ...rest }): Upload => {
      const isTooLarge = maxBytes !== null && file.size > maxBytes;
      const upload: Upload = {
        ...rest,
        ...describe(file),
        id: randomId(),
        state: isTooLarge ? "too_large" : "waiting",
        done: null,
        maxBytes: isTooLarge ? maxBytes : null,
        key: randomId(),
      };
      this.work.set(upload.id, { file, abort: null, breaks: 0, notBefore: 0 });
      return upload;
    });
    this.set([...this.list, ...added]);
    this.next();
    return added;
  }

  retry = (id: string): void => {
    const file = this.work.get(id)?.file ?? null;
    if (!file && !this.find(id)?.done) return;
    this.work.set(id, { file, abort: null, breaks: 0, notBefore: 0 });
    this.patch(id, { state: "waiting" });
    this.next();
  };

  /** Another file for an upload whose own is gone. The same one again is not stored twice. */
  replace(id: string, file: File, maxBytes: number | null): void {
    const upload = this.find(id);
    if (!upload) return;
    this.work.get(id)?.abort?.abort();
    this.work.set(id, { file, abort: null, breaks: 0, notBefore: 0 });
    const next = describe(file);
    const isSame = next.name === upload.name && next.size === upload.size;
    const isTooLarge = maxBytes !== null && file.size > maxBytes;
    this.patch(id, {
      ...next,
      key: isSame ? upload.key : randomId(),
      state: isTooLarge ? "too_large" : "waiting",
      maxBytes: isTooLarge ? maxBytes : null,
      done: null,
    });
    this.next();
  }

  /** Ends an upload in any state. Nothing of it stays. */
  remove = (id: string): void => {
    const upload = this.find(id);
    if (!upload) return;
    this.drop([upload]);
    if (RUNNING.has(upload.state)) this.deps.cancelled(upload);
    this.next();
  };

  removeAll(isGone: (upload: Upload) => boolean): void {
    this.drop(this.list.filter(isGone));
    this.next();
  }

  /** Everything of one account or one workspace, by the start of its key. */
  clear(owner: string): void {
    this.removeAll(({ scope }) => scope === owner || scope.startsWith(`${owner}:`));
  }

  setAnchor(id: string, anchor: Anchor): void {
    const upload = this.find(id);
    const known = upload?.anchor;
    if (
      !upload ||
      (known?.at === anchor.at && known.before === anchor.before && known.after === anchor.after)
    )
      return;
    upload.anchor = anchor;
    this.store();
  }

  /** The browser says that there is a connection again. */
  online = (): void => {
    this.probes = 0;
    clearTimeout(this.probe);
    this.probe = undefined;
    this.resume();
  };

  private drop(gone: readonly Upload[]): void {
    if (gone.length === 0) return;
    const ids = new Set(gone.map(({ id }) => id));
    this.set(this.list.filter(({ id }) => !ids.has(id)));
    for (const id of ids) {
      const work = this.work.get(id);
      this.work.delete(id);
      this.sent.delete(id);
      work?.abort?.abort();
    }
  }

  private next(): void {
    const running = this.list.filter(({ state }) => RUNNING.has(state));
    let free = MAX_AT_ONCE - running.length;
    const perTask = new Map<string, number>();
    const paneOf = ({ scope, taskId }: Upload) => `${scope} ${taskId}`;
    for (const upload of running) perTask.set(paneOf(upload), (perTask.get(paneOf(upload)) ?? 0) + 1);
    const now = Date.now();
    for (const upload of this.list) {
      if (free <= 0) return;
      const work = this.work.get(upload.id);
      const busy = perTask.get(paneOf(upload)) ?? 0;
      if (upload.state !== "waiting" || !work || work.notBefore > now || busy >= MAX_PER_TASK) continue;
      if (!work.file && !upload.done) continue;
      perTask.set(paneOf(upload), busy + 1);
      free -= 1;
      void this.run(upload.id, work, work.file);
    }
  }

  private async run(id: string, work: Work, file: File | null): Promise<void> {
    const abort = new AbortController();
    work.abort = abort;
    this.setSent(id, 0);
    this.patch(id, { state: this.find(id)?.done ? "finishing" : "uploading" });
    /** Cancelled, or started again with another file. */
    const isOver = () => this.work.get(id) !== work || abort.signal.aborted;
    try {
      await this.deps.whenSignedIn(false);
      if (isOver()) return;
      const known = this.find(id)?.done;
      if (known) return await this.settle(id, known, isOver);
      if (!file) return;
      // A folder, or a file that was moved or changed since it was chosen.
      if (!(await isReadable(file))) return this.patch(id, { state: "unreadable" });
      const upload = this.find(id);
      if (!upload || isOver()) return;
      const done = await this.deps.send(upload, file, {
        signal: abort.signal,
        onProgress: (sent, total) => {
          if (isOver()) return;
          const part = total > 0 ? sent / total : 0;
          this.setSent(id, part);
          if (part >= 1) this.patch(id, { state: "finishing" });
        },
      });
      await this.settle(id, done, isOver);
    } catch (error) {
      if (isOver()) return;
      // It is there and only its link is missing, whatever stood in the way of that.
      if (this.find(id)?.done) this.patch(id, { state: "failed" });
      else if (file) await this.fail(id, work, file, error);
    } finally {
      this.next();
    }
  }

  private async settle(id: string, done: UploadedFile, isOver: () => boolean): Promise<void> {
    this.setSent(id, 1);
    this.patch(id, { state: "finishing", done });
    for (let attempt = 0; !isOver(); attempt += 1) {
      const upload = this.find(id);
      if (!upload) return;
      try {
        await this.deps.settle(upload, done);
        if (isOver()) return;
        this.drop([upload]);
        for (const listener of this.finishedListeners) listener(upload);
        return;
      } catch (error) {
        const { state } = failureOf(error);
        if (state === "signed_out") await this.deps.whenSignedIn(true);
        else if (state === "offline" || state === "busy") await wait(PROBE_MS[attempt] ?? 20_000);
        else throw error;
      }
    }
  }

  private async fail(id: string, work: Work, file: File, error: unknown): Promise<void> {
    const failure = failureOf(error);
    switch (failure.state) {
      case "busy":
        // Other tabs send as well, or the server has not noticed yet that one has ended.
        work.notBefore = Date.now() + BUSY_MS;
        this.patch(id, { state: "waiting" });
        setTimeout(() => this.next(), BUSY_MS + 50);
        return;
      case "signed_out":
        this.patch(id, { state: "waiting" });
        work.notBefore = Number.POSITIVE_INFINITY;
        await this.deps.whenSignedIn(true);
        work.notBefore = 0;
        return;
      case "new_key":
        work.breaks += 1;
        this.patch(id, { state: work.breaks > 1 ? "failed" : "waiting", key: randomId() });
        return;
      case "offline":
        if (!(await isReadable(file))) return this.patch(id, { state: "unreadable" });
        work.breaks += 1;
        this.patch(id, { state: "offline" });
        this.probeSoon();
        return;
      default:
        this.patch(id, { state: failure.state, maxBytes: failure.maxBytes ?? null });
    }
  }

  /** Asks from time to time: a browser only says when its own connection is back, not the server's. */
  private probeSoon(): void {
    if (this.probe !== undefined) return;
    this.probe = setTimeout(async () => {
      const isBack = await this.deps.isReachable();
      this.probe = undefined;
      this.probes = isBack ? 0 : this.probes + 1;
      if (isBack) this.resume();
      else if (this.list.some(({ state }) => state === "offline")) this.probeSoon();
    }, PROBE_MS[this.probes] ?? 20_000);
  }

  private resume(): void {
    for (const { id, state } of this.list) {
      if (state !== "offline") continue;
      const breaks = this.work.get(id)?.breaks ?? 0;
      this.patch(id, { state: breaks >= MAX_BREAKS ? "failed" : "waiting" });
    }
    this.next();
  }

  private setSent(id: string, part: number): void {
    if (this.sentOf(id) === part) return;
    this.sent.set(id, part);
    for (const listener of this.sentListeners) listener();
  }

  private patch(id: string, change: Partial<Upload>): void {
    if (!this.find(id)) return;
    this.set(this.list.map((upload) => (upload.id === id ? { ...upload, ...change } : upload)));
  }

  private set(next: readonly Upload[]): void {
    const isStored =
      this.list.length !== next.length || next.some((upload, at) => !isSameRecord(upload, this.list[at]));
    this.list = next;
    if (isStored) this.store();
    for (const listener of this.listeners) listener();
  }

  /** Only for this tab: another one cannot tell an upload that still runs here from one that was cut off. */
  private store(): void {
    try {
      const kept = this.list.filter(({ state }) => state !== "too_large" && state !== "off");
      if (kept.length > 0) this.deps.storage?.setItem(STORE, JSON.stringify(kept));
      else this.deps.storage?.removeItem(STORE);
    } catch {
      // Then an upload that is cut off by a reload leaves no trace.
    }
  }

  private load(): readonly Upload[] {
    try {
      const stored = JSON.parse(this.deps.storage?.getItem(STORE) ?? "[]") as Upload[];
      return stored.map((upload) => ({ ...upload, state: upload.done ? "failed" : "interrupted" }));
    } catch {
      return [];
    }
  }
}

const describe = (file: File) => ({
  name: cleanFileName(file.name),
  size: file.size,
  isImage: file.type.startsWith("image/"),
});

const isSameRecord = (a: Upload, b: Upload | undefined) =>
  a.id === b?.id && a.key === b.key && a.name === b.name && a.state === b.state && a.done === b.done;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function isReadable(file: File): Promise<boolean> {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

/** What to say about an upload that waits for the person. */
export function uploadMessage(
  { state, name, size, maxBytes, done, place }: Upload,
  inWords: (bytes: number) => string,
): string {
  switch (state) {
    case "too_large":
      return maxBytes === null
        ? `${name} is too large to upload.`
        : `${name} is ${inWords(size)}. Limit is ${inWords(maxBytes)}.`;
    case "workspace_full":
      return "Workspace storage is full. Ask an admin for more space.";
    case "disk_full":
      return "Server storage is full. Try again later or contact your admin.";
    case "off":
      return "Files are turned off on this server.";
    case "unreadable":
      return `Couldn't read ${name}. It may have been moved or changed.`;
    case "offline":
      return `No connection. Waiting to upload ${name}.`;
    case "interrupted":
      return `Upload interrupted — ${name}`;
    default:
      if (!done) return `Couldn't upload ${name}`;
      return `Couldn't add ${name} to the ${place === "notes" ? "description" : place === "task" ? "task" : "comment"}`;
  }
}
