import { createHash, randomUUID } from "node:crypto";
import { type FileHandle, mkdir, open, readdir, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
  assertStorageKey,
  type ByteRange,
  type Download,
  type FileStorage,
  type Stored,
  storageFull,
  type Upload,
} from "./types";

/** Unfinished files, in the same folder tree so that moving one to its place is a single step. */
const UNFINISHED = ".tmp";
const UNFINISHED_MAX_AGE_MS = 2 * 60 * 60_000;

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | undefined)?.code;
const isFull = (err: unknown): boolean => ["ENOSPC", "EDQUOT"].includes(codeOf(err) ?? "");

async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  for (let at = 0; at < chunk.byteLength; ) {
    at += (await file.write(chunk, at, chunk.byteLength - at)).bytesWritten;
  }
}

/** Makes sure that new names in a folder survive a power cut. */
async function syncFolder(path: string): Promise<void> {
  const folder = await open(path, "r");
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

/** Files in a folder on this machine, or on a volume mounted there. */
export class LocalStorage implements FileStorage {
  readonly kind = "local";

  constructor(private readonly dir: string) {}

  private pathOf(key: string): string {
    assertStorageKey(key);
    return join(this.dir, key);
  }

  async put({ key, body, signal }: Upload): Promise<Stored> {
    const path = this.pathOf(key);
    const unfinished = join(this.dir, UNFINISHED, `${randomUUID()}.part`);
    const hash = createHash("sha256");
    let size = 0;
    try {
      const file = await open(unfinished, "wx", 0o600);
      try {
        for await (const chunk of body) {
          signal?.throwIfAborted();
          hash.update(chunk);
          size += chunk.byteLength;
          await writeAll(file, chunk);
        }
        await file.sync();
      } finally {
        await file.close();
      }
      signal?.throwIfAborted();
      const folder = dirname(path);
      const made = await mkdir(folder, { recursive: true, mode: 0o700 });
      await rename(unfinished, path);
      await syncFolder(folder);
      // Folders that are new themselves are names in the one above.
      for (let at = folder; made && at.length >= made.length; at = dirname(at)) await syncFolder(dirname(at));
    } catch (err) {
      await unlink(unfinished).catch(() => {});
      throw isFull(err) ? storageFull() : err;
    }
    return { size, sha256: hash.digest("hex") };
  }

  async get(key: string, range?: ByteRange): Promise<Download | null> {
    let file: FileHandle;
    try {
      file = await open(this.pathOf(key), "r");
    } catch (err) {
      if (codeOf(err) === "ENOENT") return null;
      throw err;
    }
    try {
      const { size } = await file.stat();
      const part = range ? { start: range.first, end: range.last } : {};
      const stream = file.createReadStream({ autoClose: true, ...part });
      return {
        size: range ? range.last - range.first + 1 : size,
        stream: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
      };
    } catch (err) {
      await file.close();
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  async check(): Promise<void> {
    const { dir } = this;
    const who = typeof process.getuid === "function" ? `${process.getuid()}:${process.getgid?.()}` : null;
    const found = await stat(dir).catch((err: unknown) => {
      if (codeOf(err) === "ENOENT") return null;
      throw new Error(`FILES_DIR: cannot look into the folder ${dir} (${codeOf(err)})`);
    });
    if (!found) {
      throw new Error(
        `FILES_DIR: the folder ${dir} does not exist. Create it, or mount a volume or folder there`,
      );
    }
    if (!found.isDirectory()) throw new Error(`FILES_DIR: ${dir} is a file, not a folder`);
    try {
      await mkdir(join(dir, UNFINISHED), { recursive: true, mode: 0o700 });
      const probe = join(dir, UNFINISHED, `${randomUUID()}.part`);
      const file = await open(probe, "wx", 0o600);
      try {
        await writeAll(file, new Uint8Array([1]));
        await file.sync();
      } finally {
        await file.close();
        await unlink(probe);
      }
    } catch (err) {
      if (isFull(err)) throw new Error(`FILES_DIR: the disk of the folder ${dir} is full`);
      if (codeOf(err) === "EROFS") {
        throw new Error(`FILES_DIR: the folder ${dir} can only be read. Mount a volume or folder there`);
      }
      const fix = who
        ? `. The server runs as ${who}; on the host run: sudo chown -R ${who} <the folder>`
        : "";
      throw new Error(`FILES_DIR: cannot write to the folder ${dir} (${codeOf(err)})${fix}`);
    }
  }

  /** Removes what a crash left unfinished. Whatever still arrives was written to a moment ago. */
  async removeUnfinished(now: Date): Promise<number> {
    const folder = join(this.dir, UNFINISHED);
    let removed = 0;
    for (const name of await readdir(folder)) {
      if (!name.endsWith(".part")) continue;
      const path = join(folder, name);
      const found = await stat(path).catch(() => null);
      if (!found || now.getTime() - found.mtimeMs < UNFINISHED_MAX_AGE_MS) continue;
      await rm(path, { force: true });
      removed += 1;
    }
    return removed;
  }
}
