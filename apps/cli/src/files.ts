import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { copyFile, type FileHandle, link, mkdtemp, open, rename, rm, stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as pause } from "node:timers/promises";
import {
  type OpenedFile,
  type StreamedFile,
  TaskboardApiError,
  type UploadedFile,
  type WorkspaceClient,
} from "@taskboard/client";
import { cleanFileName } from "@taskboard/core/browser";
import { CliError } from "./errors";
import { printable } from "./format";

/** Uploads the server takes from one key side by side. */
const AT_ONCE = 4;
const BUSY_PAUSE_MS = 2_000;
const BUSY_PATIENCE_MS = 5 * 60_000;
const PIECE_BYTES = 256 * 1024;
const TRIES = 3;

export const codeOf = (err: unknown) => (err as NodeJS.ErrnoException | undefined)?.code;
const reasonOf = (err: unknown): string => {
  const code = codeOf(err);
  if (code === "ENOENT") return "there is no such file";
  if (code === "EACCES" || code === "EPERM") return "no permission";
  if (code === "ENOSPC") return "the disk is full";
  return err instanceof Error ? err.message : String(err);
};

export type Source = {
  /** As typed, for messages. */
  path: string;
  name: string;
  /** Where it really is; another place for what came from standard input. */
  at: string;
};

/** The files to send, all of them looked at first, so that a typo is found before anything is sent. */
export async function sourcesOf(paths: string[], name: string | undefined): Promise<Source[]> {
  return await Promise.all(
    paths.map(async (path) => {
      const found = await stat(path).catch((err: unknown) => {
        throw new CliError(`${path}: ${reasonOf(err)}`);
      });
      if (!found.isFile()) throw new CliError(`${path}: only files can be attached`);
      return { path, name: name ?? basename(path), at: path };
    }),
  );
}

/**
 * Runs `send` with what comes from a pipe, once all of it is here and in a file only this user can read.
 * Whatever writes to the pipe may take its time, which no upload could, and the file can be sent twice.
 */
export async function withPiped<T>(
  input: Readable,
  { name, signal }: { name: string; signal: AbortSignal },
  send: (source: Source) => Promise<T>,
): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "taskboard-")).catch((err: unknown) => {
    throw new CliError(`${tmpdir()}: ${reasonOf(err)}. Set TMPDIR to another folder`);
  });
  try {
    const at = join(folder, "stdin");
    await pipeline(input, createWriteStream(at, { flags: "wx", mode: 0o600 }), { signal }).catch(
      (err: unknown) => {
        if (signal.aborted) throw new CliError("Cancelled");
        const full = `there is no room for it in ${tmpdir()}. Set TMPDIR to a folder with more`;
        throw new CliError(`stdin: ${codeOf(err) === "ENOSPC" ? full : reasonOf(err)}`);
      },
    );
    return await send({ path: "-", name, at });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** A file that is open for as long as it is being sent, so that every try sends the very same one. */
class LocalFile {
  /** Why it could not be read to its end; to the server that only looks like a lost connection. */
  failure: Error | null = null;

  private constructor(
    private readonly handle: FileHandle,
    private readonly size: number,
    private readonly changedAt: number,
  ) {}

  static async open(path: string): Promise<LocalFile> {
    const handle = await open(path, "r");
    const { size, mtimeMs } = await handle.stat();
    return new LocalFile(handle, size, mtimeMs);
  }

  /** What goes wrong with the file itself, and not what ends the reading from outside. */
  private async ofFile<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      this.failure = err instanceof CliError ? err : new CliError(reasonOf(err));
      throw err;
    }
  }

  private async *read(): AsyncGenerator<Uint8Array> {
    // The last piece waits until it is certain that all of them belong together.
    let last: Uint8Array | null = null;
    for (let at = 0; at < this.size; ) {
      const piece = new Uint8Array(Math.min(PIECE_BYTES, this.size - at));
      const { bytesRead } = await this.ofFile(() => this.handle.read(piece, 0, piece.byteLength, at));
      if (!bytesRead) break;
      if (last) yield last;
      last = piece.subarray(0, bytesRead);
      at += bytesRead;
    }
    await this.ofFile(async () => {
      const { size, mtimeMs } = await this.handle.stat();
      if (size !== this.size || mtimeMs !== this.changedAt) {
        throw new CliError("it changed while it was read. Try again, or send a copy");
      }
    });
    if (last) yield last;
  }

  stream(): StreamedFile {
    const stream = Readable.toWeb(Readable.from(this.read(), { objectMode: false }));
    return { size: this.size, stream: stream as StreamedFile["stream"] };
  }

  async close(): Promise<void> {
    await this.handle.close();
  }
}

type Uploader = Pick<WorkspaceClient["files"], "upload" | "attach">;
export type SendOptions = {
  attach: boolean;
  signal: AbortSignal;
  /** Told once when the server has too many uploads and this waits for its turn. */
  onWait?: () => void;
  pauseMs?: number;
  /** How long to wait for a turn altogether. */
  patienceMs?: number;
};

/** Sends one file. The key makes a second try safe, also when only the answer to the first was lost. */
async function sendOne(
  files: Uploader,
  task: string,
  source: Source,
  { attach, signal, onWait, pauseMs = BUSY_PAUSE_MS, patienceMs = BUSY_PATIENCE_MS }: SendOptions,
): Promise<UploadedFile> {
  const idempotencyKey = randomUUID();
  const file = await LocalFile.open(source.at).catch((err: unknown) => {
    throw new CliError(reasonOf(err));
  });
  try {
    let failures = 0;
    let waitsSince: number | null = null;
    for (;;) {
      try {
        return await files.upload(task, file.stream(), { attach, signal, name: source.name, idempotencyKey });
      } catch (err) {
        if (file.failure) throw file.failure;
        const code = err instanceof TaskboardApiError ? err.code : null;
        if (code === "busy") {
          if (waitsSince === null) onWait?.();
          waitsSince ??= performance.now();
          if (performance.now() - waitsSince >= patienceMs) throw err;
        } else if (code !== "network" || ++failures >= TRIES) throw err;
        await pause(pauseMs, undefined, { signal }).catch(() => {});
        if (signal.aborted) throw err;
      }
    }
  } finally {
    await file.close();
  }
}

/**
 * Nothing after one of these can work either: no connection or no valid key, no such task, a workspace that
 * is archived, or a server that keeps no files, or no more of them.
 */
const ENDS_ALL = new Set([
  ...["network", "cancelled", "redirect", "unauthorized", "forbidden", "not_found", "workspace_archived"],
  ...["files_off", "storage_full", "unavailable", "busy"],
]);
const endsAll = (err: unknown): boolean => err instanceof TaskboardApiError && ENDS_ALL.has(err.code);

type Result = { file: UploadedFile } | { error: unknown } | null;

/**
 * Sends files, four at a time, and attaches them in the order they were given, whichever arrives first.
 * One that fails does not stop the others, unless they would all fail for the same reason.
 */
export async function sendAll(
  files: Uploader,
  task: string,
  sources: Source[],
  opts: SendOptions,
): Promise<Result[]> {
  let next = 0;
  let isOver = false;
  let hasWaited = false;
  const onWait = () => {
    if (!hasWaited) opts.onWait?.();
    hasWaited = true;
  };
  const settle = async (run: () => Promise<UploadedFile>): Promise<Result> => {
    try {
      return { file: await run() };
    } catch (error) {
      if (endsAll(error)) isOver = true;
      return { error };
    }
  };
  // One file can be attached by the upload itself.
  const later = opts.attach && sources.length > 1;
  const arrived: ((result: Result) => void)[] = [];
  const arrivals = sources.map(() => new Promise<Result>((resolve) => arrived.push(resolve)));
  const worker = async () => {
    for (let index = next++; index < sources.length; index = next++) {
      const source = sources[index] as Source;
      const sent = isOver
        ? null
        : await settle(() =>
            sendOne(files, task, source, { ...opts, onWait, attach: opts.attach && !later }),
          );
      arrived[index]?.(sent);
    }
  };
  for (let i = 0; i < Math.min(AT_ONCE, sources.length); i++) void worker();
  const results: Result[] = [];
  for (const arrival of arrivals) {
    const sent = await arrival;
    const file = sent && "file" in sent ? sent.file.file : null;
    results.push(
      file && later && !opts.signal.aborted
        ? await settle(async () => ({ file, attachment: await files.attach(task, file.id) }))
        : sent,
    );
  }
  return results;
}

/** The name to save a file under: only ever a name, whatever the server says it is. */
export function localName(name: string): string {
  const clean = cleanFileName(name);
  return process.platform === "win32" ? clean.replace(/[<>:"|?*]/g, "_") : clean;
}

/** The contents as they arrive, which end in a failure when that was not the whole file or not the right one. */
export async function receive(
  { body, size, sha256 }: OpenedFile,
  out: NodeJS.WritableStream,
  opts: { signal: AbortSignal; end?: boolean },
): Promise<number> {
  const hash = createHash("sha256");
  let arrived = 0;
  const check = new Transform({
    transform(chunk: Uint8Array, _encoding, next) {
      hash.update(chunk);
      arrived += chunk.byteLength;
      next(null, chunk);
    },
    flush(next) {
      // Not every proxy passes on both.
      const isWhole = size === null || arrived === size;
      const isRight = sha256 === null || hash.digest("hex") === sha256;
      next(isWhole && isRight ? null : new CliError("The download did not arrive completely"));
    },
  });
  const source = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
  await pipeline(source, check, out, opts);
  return arrived;
}

/** Where a download goes: the path that was given, inside it for a folder, or here under its own name. */
async function targetOf(output: string | undefined, name: string): Promise<string> {
  if (output === undefined) return localName(name);
  const found = await stat(output).catch(() => null);
  return found?.isDirectory() ? join(output, localName(name)) : output;
}

/**
 * Saves a download. It gets its name only once all of it is there, so a file under that name is always
 * whole, and one that is there already is never replaced without `force`.
 */
export async function save(
  file: OpenedFile,
  { output, force, signal }: { output: string | undefined; force: boolean; signal: AbortSignal },
): Promise<{ path: string; size: number }> {
  const path = await targetOf(output, file.name);
  const shown = printable(path);
  const exists = () =>
    new CliError(`${shown} is there already. Pass --force to replace it, or -o for another name`);
  const part = join(dirname(path), `.${randomUUID()}.part`);
  try {
    const found = await stat(path).catch(() => null);
    if (found && !found.isFile()) throw new CliError(`${shown} is not a normal file`);
    if (found && !force) throw exists();
    const size = await receive(file, createWriteStream(part, { flags: "wx" }), { signal });
    const saved = { path, size };
    if (force) {
      await rename(part, path);
      return saved;
    }
    // Unlike a rename, neither of these replaces a file that appeared in the meantime.
    try {
      await link(part, path);
    } catch (err) {
      if (codeOf(err) === "EEXIST") throw exists();
      await copyFile(part, path, constants.COPYFILE_EXCL);
    }
    return saved;
  } catch (err) {
    await file.body.cancel().catch(() => {});
    if (signal.aborted) throw new CliError("Cancelled");
    if (codeOf(err) === "EEXIST") throw exists();
    throw err instanceof CliError ? err : new CliError(`${shown}: ${reasonOf(err)}`);
  } finally {
    await unlink(part).catch(() => {});
  }
}

/** Runs something that Ctrl+C ends in an orderly way, so that it can remove what it left half done. */
export async function interruptible<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of signals) process.once(name, stop);
  try {
    return await run(controller.signal);
  } finally {
    for (const name of signals) process.off(name, stop);
  }
}
