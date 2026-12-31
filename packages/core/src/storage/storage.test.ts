import { randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type FileStorage, Storages, storageKeyOf } from "./index";
import { LocalStorage } from "./local";
import { partSizeOf, S3Storage } from "./s3";

const MIB = 1024 * 1024;
const newKey = () => storageKeyOf("team", randomUUID());

async function* inChunks(data: Uint8Array, bytes = 100_000): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < data.byteLength; at += bytes) yield data.subarray(at, at + bytes);
}

async function contentsOf(storage: FileStorage, key: string): Promise<Buffer | null> {
  const found = await storage.get(key);
  if (!found) return null;
  const data = Buffer.from(await new Response(found.stream).arrayBuffer());
  expect(data.byteLength).toBe(found.size);
  return data;
}

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "taskboard-files-"));
  onTestFinished(async () => {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

async function local() {
  const dir = await folder();
  const storage = new LocalStorage(dir);
  await storage.check();
  const all = async () =>
    (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return { dir, storage, all };
}

type Options = { fail?: (req: IncomingMessage, times: number) => number | "hang" | "drop" | undefined };

/** A bucket in memory that takes parts, and can be told to fail. */
async function bucket({ fail }: Options = {}) {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, Map<number, Buffer>>();
  const seen: string[] = [];
  const times = new Map<string, number>();
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://bucket");
    const key = url.pathname;
    const line = `${req.method} ${[...url.searchParams.keys()].join(" ")}`.trim();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    seen.push(line);
    times.set(line, (times.get(line) ?? 0) + 1);
    const failure = fail?.(req, times.get(line) ?? 0);
    if (failure === "hang") return;
    if (failure === "drop") return void req.socket.destroy();
    if (failure) return void res.writeHead(failure).end(`<Error><Code>Broken${failure}</Code></Error>`);
    expect(req.headers.authorization).toContain("AWS4-HMAC-SHA256 Credential=id/");
    expect(req.headers["x-amz-content-sha256"]).toMatch(/^[0-9a-f]{64}$/);
    const uploadId = url.searchParams.get("uploadId");
    const parts = uploadId ? uploads.get(uploadId) : undefined;
    if (req.method === "PUT" && uploadId) {
      const number = Number(url.searchParams.get("partNumber"));
      parts?.set(number, body);
      return void res.writeHead(200, { etag: `"part-${number}"` }).end();
    }
    if (req.method === "PUT") {
      objects.set(key, body);
      return void res.writeHead(200).end();
    }
    if (req.method === "POST" && url.searchParams.has("uploads")) {
      const id = randomUUID();
      uploads.set(id, new Map());
      return void res.writeHead(200).end(`<Result><UploadId>${id}</UploadId></Result>`);
    }
    if (req.method === "POST" && uploadId) {
      if (!parts) return void res.writeHead(404).end("<Error><Code>NoSuchUpload</Code></Error>");
      const sizes = [...parts.values()].map((part) => part.byteLength);
      if (sizes.slice(0, -1).some((size) => size < 5 * MIB)) {
        return void res.writeHead(400).end("<Error><Code>EntityTooSmall</Code></Error>");
      }
      const wanted = [...body.toString().matchAll(/<PartNumber>(\d+)</g)].map(([, n]) => Number(n));
      objects.set(key, Buffer.concat(wanted.map((n) => parts.get(n) ?? Buffer.alloc(0))));
      uploads.delete(uploadId);
      return void res.writeHead(200).end("<Done/>");
    }
    if (req.method === "DELETE") {
      if (uploadId) uploads.delete(uploadId);
      else objects.delete(key);
      return void res.writeHead(204).end();
    }
    const all = objects.get(key);
    if (!all) return void res.writeHead(404).end("<Error><Code>NoSuchKey</Code></Error>");
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "") ?? [];
    const found = first ? all.subarray(Number(first), Number(last) + 1) : all;
    res.writeHead(first ? 206 : 200, { "content-length": found.byteLength });
    res.end(req.method === "HEAD" ? undefined : found);
  };
  const server = createServer((req, res) => void answer(req, res).catch(() => req.socket.destroy()));
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const keys = { accessKeyId: "id", secretAccessKey: "secret" };
  const place = { bucket: "files", region: "us-east-1", endpoint, forcePathStyle: true, prefix: "team/" };
  return {
    storage: new S3Storage({ ...place, ...keys }),
    objects,
    uploads,
    seen,
    place: { ...place, ...keys },
  };
}

describe.each([
  ["a folder", async () => (await local()).storage as FileStorage],
  ["a bucket", async () => (await bucket()).storage as FileStorage],
])("%s", (_, make) => {
  it("reads a part of a file", async () => {
    const storage = await make();
    const key = storageKeyOf("ws", randomUUID());
    await storage.put({ key, body: new Blob(["0123456789"]).stream(), size: 10 });
    const part = await storage.get(key, { first: 3, last: 5 });
    expect(part?.size).toBe(3);
    expect(await new Response(part?.stream).text()).toBe("345");
  });

  it("keeps files of any size as they are, whether the size is known or not", async () => {
    const storage = await make();
    for (const bytes of [0, 1, 5 * MIB, 5 * MIB + 1, 12 * MIB]) {
      const data = randomBytes(bytes);
      for (const size of [bytes, null]) {
        const key = newKey();
        const stored = await storage.put({ key, body: inChunks(data), size });
        expect(stored.size).toBe(bytes);
        expect(stored.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect((await contentsOf(storage, key))?.equals(data)).toBe(true);
      }
    }
  }, 30_000);

  it("knows nothing of files that are not there, and removes them twice", async () => {
    const storage = await make();
    const key = newKey();
    expect(await storage.get(key)).toBeNull();
    await storage.put({ key, body: inChunks(Buffer.from("x")), size: 1 });
    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.get(key)).toBeNull();
  });

  it("takes no key that is not one of ours", async () => {
    const storage = await make();
    for (const key of [
      "../secret",
      "w/team/../../x",
      `/${newKey()}`,
      `${newKey()}/..`,
      `${newKey()}\n`,
      "",
    ]) {
      await expect(storage.get(key), key).rejects.toThrow("not a storage key");
      await expect(storage.delete(key), key).rejects.toThrow("not a storage key");
      await expect(storage.put({ key, body: inChunks(Buffer.from("x")), size: 1 }), key).rejects.toThrow(
        "not a storage key",
      );
    }
  });
});

describe("a folder", () => {
  it("has nothing left of an upload that ends early", async () => {
    const { storage, all } = await local();
    async function* broken() {
      yield randomBytes(MIB);
      throw new Error("gone");
    }
    await expect(storage.put({ key: newKey(), body: broken(), size: null })).rejects.toThrow("gone");
    const abort = new AbortController();
    async function* cancelled() {
      yield randomBytes(10);
      abort.abort(new Error("cancelled"));
      yield randomBytes(10);
    }
    const put = storage.put({ key: newKey(), body: cancelled(), size: 20, signal: abort.signal });
    await expect(put).rejects.toThrow("cancelled");
    expect(await all()).toEqual([]);
  });

  it("says plainly that the disk is full, and leaves no half file", async () => {
    const { dir, storage, all } = await local();
    const handle = await open(dir, "r");
    const files = Object.getPrototypeOf(handle) as { write: () => Promise<unknown> };
    await handle.close();
    const write = vi.spyOn(files, "write");
    onTestFinished(() => write.mockRestore());
    write.mockResolvedValueOnce({ bytesWritten: 3 });
    write.mockRejectedValueOnce(Object.assign(new Error("no space"), { code: "ENOSPC" }));
    await expect(
      storage.put({ key: newKey(), body: inChunks(randomBytes(10)), size: 10 }),
    ).rejects.toMatchObject({ code: "storage_full", message: expect.stringContaining("no space left") });
    expect(await all()).toEqual([]);
  });

  it("is only readable by the server", async () => {
    const { dir, storage } = await local();
    const key = newKey();
    await storage.put({ key, body: inChunks(Buffer.from("x")), size: 1 });
    expect((await stat(join(dir, key))).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "w"))).mode & 0o777).toBe(0o700);
  });

  it("cannot start when it is missing, a file or not writable, and says what to do", async () => {
    const dir = await folder();
    await expect(new LocalStorage(join(dir, "none")).check()).rejects.toThrow(/does not exist. Create it/);
    await writeFile(join(dir, "file"), "x");
    await expect(new LocalStorage(join(dir, "file")).check()).rejects.toThrow(/is a file, not a folder/);
    if (process.getuid?.() === 0) return;
    await mkdir(join(dir, "closed"), { mode: 0o500 });
    await expect(new LocalStorage(join(dir, "closed")).check()).rejects.toThrow(
      new RegExp(`cannot write to the folder .*closed \\(EACCES\\).*sudo chown -R ${process.getuid?.()}:`),
    );
  });

  it("clears away what a crash left, but nothing that is being written", async () => {
    const { dir, storage, all } = await local();
    const now = new Date();
    for (const [name, hoursAgo] of [
      ["old.part", 3],
      ["new.part", 1],
    ] as const) {
      const path = join(dir, ".tmp", name);
      await writeFile(path, "x");
      const at = new Date(now.getTime() - hoursAgo * 3_600_000);
      await utimes(path, at, at);
    }
    expect(await storage.removeUnfinished(now)).toBe(1);
    expect((await all()).map((entry) => entry.name)).toEqual(["new.part"]);
  });
});

describe("a bucket", () => {
  it("gets small files in one piece and large ones in parts, below its prefix", async () => {
    const { storage, seen, objects } = await bucket();
    const small = newKey();
    await storage.put({ key: small, body: inChunks(randomBytes(5 * MIB)), size: 5 * MIB });
    expect(seen).toEqual(["PUT"]);
    expect([...objects.keys()]).toEqual([`/files/team/${small}`]);
    seen.length = 0;
    await storage.put({ key: newKey(), body: inChunks(randomBytes(33 * MIB)), size: null });
    expect(seen).toEqual(["POST uploads", ...Array(3).fill("PUT partNumber uploadId"), "POST uploadId"]);
  });

  it("has parts large enough for any file", () => {
    for (const size of [6 * MIB, 50_000 * MIB, 50_001 * MIB, 5_000_000 * MIB]) {
      const part = partSizeOf(size);
      expect(part).toBeGreaterThanOrEqual(5 * MIB);
      expect(part % MIB).toBe(0);
      expect(Math.ceil(size / part)).toBeLessThanOrEqual(10_000);
    }
    // Nobody knows how large, and still all alike.
    expect(partSizeOf(null) * 10_000).toBeGreaterThan(150_000 * MIB);
  });

  it("ends a download that stands still, but not one that nobody reads", async () => {
    const { place } = await bucket();
    const answers = [
      new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new Uint8Array(3)),
      }),
      new Blob([new Uint8Array(3)]).stream(),
    ];
    const fetched = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(answers.shift()));
    onTestFinished(() => fetched.mockRestore());
    const impatient = new S3Storage(place, 50);
    const stalled = (await impatient.get(newKey()))?.stream.getReader();
    expect((await stalled?.read())?.value).toHaveLength(3);
    await expect(stalled?.read()).rejects.toMatchObject({ code: "unavailable" });
    // The reader takes its time, which is not the fault of the service.
    const slow = (await impatient.get(newKey()))?.stream.getReader();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await slow?.read())?.value).toHaveLength(3);
  });

  it("tries again when the service fails for a moment, and gives up in plain words", async () => {
    const flaky = await bucket({
      fail: (req, times) => {
        if (times > 1) return undefined;
        return req.url?.includes("partNumber=1&") ? 503 : req.url?.includes("uploads") ? "drop" : undefined;
      },
    });
    const data = randomBytes(6 * MIB);
    const key = newKey();
    await flaky.storage.put({ key, body: inChunks(data), size: null });
    expect((await contentsOf(flaky.storage, key))?.equals(data)).toBe(true);

    const down = await bucket({ fail: () => 500 });
    const unavailable = { code: "unavailable", message: expect.not.stringContaining("Broken") };
    await expect(
      down.storage.put({ key, body: inChunks(data), size: data.byteLength }),
    ).rejects.toMatchObject(unavailable);
    await expect(down.storage.get(key)).rejects.toMatchObject(unavailable);
    const refused = await bucket({ fail: () => 403 });
    await expect(refused.storage.get(key)).rejects.toMatchObject(unavailable);
    expect(refused.seen).toEqual(["GET"]);
    await expect(refused.storage.check()).rejects.toThrow(
      /cannot write to the bucket files at .*403 Broken403/,
    );
    const full = await bucket({ fail: () => 507 });
    await expect(full.storage.put({ key, body: inChunks(data), size: null })).rejects.toMatchObject({
      code: "storage_full",
    });
  }, 30_000);

  it("notices that a large file is complete although the answer got lost", async () => {
    let isLost = false;
    const { storage, uploads, objects } = await bucket({
      fail: (req) => {
        if (req.method !== "POST" || !req.url?.includes("uploadId=") || isLost) return undefined;
        isLost = true;
        const id = new URL(req.url, "http://x").searchParams.get("uploadId") ?? "";
        const parts = uploads.get(id);
        objects.set(new URL(req.url, "http://x").pathname, Buffer.concat([...(parts?.values() ?? [])]));
        uploads.delete(id);
        return "drop";
      },
    });
    const data = randomBytes(6 * MIB);
    const key = newKey();
    await storage.put({ key, body: inChunks(data), size: data.byteLength });
    expect((await contentsOf(storage, key))?.equals(data)).toBe(true);
  });

  it("has nothing left of an upload that is cancelled, also in the middle of a part", async () => {
    const abort = new AbortController();
    const { storage, uploads, objects, seen } = await bucket({
      fail: (req) => {
        if (!req.url?.includes("partNumber=2")) return undefined;
        setTimeout(() => abort.abort(new Error("cancelled")), 20);
        return "hang";
      },
    });
    const put = storage.put({
      key: newKey(),
      body: inChunks(randomBytes(20 * MIB)),
      size: null,
      signal: abort.signal,
    });
    await expect(put).rejects.toThrow("cancelled");
    expect(seen.at(-1)).toBe("DELETE uploadId");
    expect([uploads.size, objects.size]).toEqual([0, 0]);
  });

  it("keeps the memory for parts within bounds, and lets one very large file through", async () => {
    const { storage } = await bucket();
    const waiting: (() => void)[] = [];
    async function* slow(): AsyncGenerator<Uint8Array> {
      yield randomBytes(1);
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    const start = (size: number | null) =>
      storage.put({ key: newKey(), body: slow(), size }).catch((err) => err);
    // 16 times 16 MiB fit, and the next one has to wait.
    const running = Array.from({ length: 16 }, () => start(null));
    await vi.waitFor(() => expect(waiting).toHaveLength(16));
    expect(await start(null)).toMatchObject({ code: "busy" });
    for (const resolve of waiting.splice(0)) resolve();
    for (const stored of await Promise.all(running)) expect(stored).toMatchObject({ size: 1 });
    // Its parts alone are more than that.
    const huge = start(4_000_000 * MIB);
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    expect(await start(null)).toMatchObject({ code: "busy" });
    waiting[0]?.();
    await huge;
    const again = start(null);
    await vi.waitFor(() => expect(waiting).toHaveLength(2));
    waiting[1]?.();
    expect(await again).toMatchObject({ size: 1 });
  });

  it("can be named in front of the address", async () => {
    const { place } = await bucket();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("x"));
    onTestFinished(() => fetch.mockRestore());
    const key = newKey();
    const endpoint = "https://s3.eu-central-1.amazonaws.com";
    await new S3Storage({ ...place, endpoint, forcePathStyle: false }).get(key);
    expect(String(fetch.mock.calls[0]?.[0])).toBe(`https://files.s3.eu-central-1.amazonaws.com/team/${key}`);
  });
});

it("finds a file where it was put, and says so when that place is gone from the settings", async () => {
  const dir = await folder();
  const { place } = await bucket();
  const both = new Storages({ storage: "s3", local: { dir }, s3: place });
  expect(both.active?.kind).toBe("s3");
  expect(both.of("local").kind).toBe("local");
  const one = new Storages({ storage: "local", local: { dir }, s3: null });
  expect(() => one.of("s3")).toThrow(expect.objectContaining({ code: "unavailable" }));
  expect(new Storages({ storage: null, local: null, s3: null }).active).toBeNull();
  expect(await readFile(join(dir, "x")).catch(() => null)).toBeNull();
});
