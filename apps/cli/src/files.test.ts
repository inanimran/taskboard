import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
  createClient,
  type OpenedFile,
  type StreamedFile,
  type TaskAttachment,
  TaskboardApiError,
  type UploadedFile,
} from "@taskboard/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { localName, save, sendAll, sourcesOf, withPiped } from "./files";
import { formatBytes, printable } from "./format";
import { nodeFetch } from "./nodeFetch";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "taskboard-cli-files-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const never = new AbortController().signal;
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const download = (text: string, more: Partial<OpenedFile> = {}): OpenedFile => ({
  name: "a.txt",
  size: text.length,
  sha256: hashOf(text),
  body: new Blob([text]).stream(),
  ...more,
});

describe("a download", () => {
  const options = { output: undefined as string | undefined, force: false, signal: never };

  it("never replaces anything without --force, and leaves nothing half done", async () => {
    const path = join(dir, "a.txt");
    expect(await save(download("one"), { ...options, output: dir })).toEqual({ path, size: 3 });
    await expect(save(download("two"), { ...options, output: path })).rejects.toThrow(
      /is there already.*--force/,
    );
    expect(readFileSync(path, "utf8")).toBe("one");
    await save(download("three"), { ...options, output: path, force: true });
    expect(readFileSync(path, "utf8")).toBe("three");

    await expect(
      save(download("cut", { size: 9 }), { ...options, output: path, force: true }),
    ).rejects.toThrow("did not arrive completely");
    const cancel = new AbortController();
    const slow = new ReadableStream<Uint8Array>({ pull: () => cancel.abort() });
    const cancelled = download("abc", { name: "b.txt", body: slow });
    await expect(save(cancelled, { ...options, output: dir, signal: cancel.signal })).rejects.toThrow(
      "Cancelled",
    );
    expect(readdirSync(dir)).toEqual(["a.txt"]);
    expect(readFileSync(path, "utf8")).toBe("three");
  });

  it("is checked by whatever the way there left of its size and hash", async () => {
    const force = { ...options, output: join(dir, "a.txt"), force: true };
    const cases: [Partial<OpenedFile>, boolean][] = [
      [{ size: null }, true],
      [{ sha256: null }, true],
      [{ size: null, sha256: null }, true],
      [{ size: null, sha256: hashOf("other") }, false],
      [{ sha256: hashOf("other") }, false],
      [{ size: 4, sha256: null }, false],
    ];
    for (const [more, isGood] of cases) {
      const saving = save(download("one", more), force);
      if (isGood) expect(await saving).toMatchObject({ size: 3 });
      else await expect(saving, JSON.stringify(more)).rejects.toThrow("did not arrive completely");
    }
  });

  it("does not replace a file that appears while it runs", async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        writeFileSync(join(dir, "a.txt"), "theirs");
        controller.enqueue(new Uint8Array(3));
        controller.close();
      },
    });
    await expect(
      save(download("", { size: 3, sha256: null, body }), { ...options, output: dir }),
    ).rejects.toThrow("is there already");
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("theirs");
    expect(readdirSync(dir)).toEqual(["a.txt"]);
  });

  it("stays inside the chosen folder, whatever the server calls it", async () => {
    const inside = join(dir, "inside");
    mkdirSync(inside);
    for (const [name, saved] of [
      ["../../evil.sh", "evil.sh"],
      ["/etc/passwd", "passwd"],
      ["..\\..\\win.ini", "win.ini"],
      ["..", "file"],
      [".bashrc", "bashrc"],
      ["a\u001b[31m\u0000b.txt", "a[31mb.txt"],
    ] as const) {
      expect(localName(name)).toBe(saved);
      expect(await save(download("x", { name }), { ...options, output: inside })).toMatchObject({
        path: join(inside, saved),
      });
    }
    expect(readdirSync(dir)).toEqual(["inside"]);
  });

  it("replaces a link itself, not what it leads to, and no folder or device", async () => {
    writeFileSync(join(dir, "target"), "keep");
    symlinkSync(join(dir, "target"), join(dir, "link"));
    await save(download("new"), { ...options, output: join(dir, "link"), force: true });
    expect(readFileSync(join(dir, "target"), "utf8")).toBe("keep");
    await expect(save(download("x"), { ...options, output: "/dev/null", force: true })).rejects.toThrow(
      "is not a normal file",
    );
    await expect(save(download("x"), { ...options, output: join(dir, "no/a") })).rejects.toThrow(
      "no such file",
    );
  });
});

describe("uploads", () => {
  const paths = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const path = join(dir, `${i}.txt`);
      writeFileSync(path, `file ${i}`);
      return path;
    });
  const done = (name: string) => ({ file: { name, id: name }, attachment: null }) as unknown as UploadedFile;
  /** Attaching answers with the name, to see in which order it was asked for. */
  const attach = vi.fn(async (_task: string, id: string) => ({ id }) as unknown as TaskAttachment);
  const refusal = (status: number, code: string) => new TaskboardApiError(status, code, code);

  it("go four at a time, in order, and one that fails stops only itself", async () => {
    let running = 0;
    let most = 0;
    const upload = vi.fn(async (_task: string, _file: unknown, opts: { name?: string } = {}) => {
      running += 1;
      most = Math.max(most, running);
      // The first ones take longest.
      await new Promise((resolve) => setTimeout(resolve, 20 - 2 * Number.parseInt(opts.name ?? "", 10)));
      running -= 1;
      if (opts.name === "3.txt") throw refusal(413, "too_large");
      return done(opts.name ?? "");
    });
    const sources = await sourcesOf(paths(11), undefined);
    const results = await sendAll({ upload, attach }, "WEB-1", sources, { attach: true, signal: never });
    expect(most).toBe(4);
    // Attached one by one, as they were typed.
    expect(attach.mock.calls.map(([, id]) => id)).toEqual(
      [0, 1, 2, 4, 5, 6, 7, 8, 9, 10].map((number) => `${number}.txt`),
    );
    expect(results.map((result) => (result && "file" in result ? result.file.file.name : "failed"))).toEqual([
      ...["0.txt", "1.txt", "2.txt", "failed", "4.txt", "5.txt"],
      ...["6.txt", "7.txt", "8.txt", "9.txt", "10.txt"],
    ]);
  });

  it("wait when the server is busy, and try a lost one again under the same key", async () => {
    const keys: unknown[] = [];
    const answers = [refusal(429, "busy"), refusal(429, "busy"), refusal(429, "busy"), refusal(0, "network")];
    const upload = async (_task: string, _file: unknown, opts: { idempotencyKey?: string } = {}) => {
      keys.push(opts.idempotencyKey);
      const failure = answers.shift();
      if (failure) throw failure;
      return done("0.txt");
    };
    const sources = await sourcesOf(paths(1), undefined);
    const sent = await sendAll({ upload, attach }, "WEB-1", sources, {
      attach: true,
      signal: never,
      pauseMs: 1,
    });
    expect(sent[0]).toHaveProperty("file");
    expect(keys).toHaveLength(5);
    expect(new Set(keys).size).toBe(1);
  });

  it("wait for their turn only for a while, and say so once", async () => {
    const upload = async () => {
      throw refusal(429, "busy");
    };
    const onWait = vi.fn();
    const sources = await sourcesOf(paths(6), undefined);
    const patient = { attach: true, signal: never, onWait, pauseMs: 1, patienceMs: 30 };
    const results = await sendAll({ upload, attach }, "WEB-1", sources, patient);
    expect(onWait).toHaveBeenCalledOnce();
    expect(results.map((result) => (result && "error" in result ? result.error : result))).toEqual([
      ...Array(4).fill(expect.objectContaining({ code: "busy" })),
      ...[null, null],
    ]);
  });

  it.each([
    ["conflict", 409, 9],
    ["idempotency_conflict", 409, 9],
    ["too_large", 413, 9],
    ["files_off", 409, 4],
    ["workspace_archived", 409, 4],
    ["not_found", 404, 4],
    ["storage_full", 507, 4],
  ])("after %s send only what could still work", async (code, status, asked) => {
    const upload = vi.fn(async () => {
      throw refusal(status, code);
    });
    const sources = await sourcesOf(paths(9), undefined);
    await sendAll({ upload, attach }, "WEB-1", sources, { attach: true, signal: never });
    expect(upload).toHaveBeenCalledTimes(asked);
  });

  it.each<[string, (path: string) => void]>([
    ["shorter", (path) => truncateSync(path, 10)],
    ["longer", (path) => appendFileSync(path, "more")],
    ["other", (path) => utimesSync(path, 1, 1)],
  ])("fail for a file that gets %s while it is read, without trying again", async (_, change) => {
    const [path = ""] = paths(1);
    writeFileSync(path, new Uint8Array(3_000_000));
    const got: number[] = [];
    // Like the real one, it only sees that the body breaks off.
    const upload = vi.fn(async (_task: string, file: Blob | StreamedFile) => {
      let size = 0;
      try {
        for await (const chunk of (file as StreamedFile).stream) {
          if (!size) change(path);
          size += chunk.byteLength;
        }
      } catch {
        throw refusal(0, "network");
      } finally {
        got.push(size);
      }
      return done("0.txt");
    });
    const sources = await sourcesOf([path], undefined);
    const [result] = await sendAll({ upload, attach }, "WEB-1", sources, {
      ...{ attach: true, signal: never, pauseMs: 1 },
    });
    expect(result).toMatchObject({
      error: { message: expect.stringContaining("changed while it was read") },
    });
    // The server never has all that was announced, so it cannot take it for the whole file.
    expect(got).toHaveLength(1);
    expect(got[0]).toBeLessThan(3_000_000);
  });

  it("send the same file again after a lost connection, also when another one took its place", async () => {
    const [path = ""] = paths(1);
    const texts: string[] = [];
    const upload = async (_task: string, file: Blob | StreamedFile) => {
      texts.push(await new Response((file as StreamedFile).stream).text());
      if (texts.length > 1) return done("0.txt");
      rmSync(path);
      writeFileSync(path, "another");
      throw refusal(0, "network");
    };
    const sources = await sourcesOf([path], undefined);
    await sendAll({ upload, attach }, "WEB-1", sources, { attach: true, signal: never, pauseMs: 1 });
    expect(texts).toEqual(["file 0", "file 0"]);
  });

  it("keep what comes from a pipe in a private place, and leave nothing there", async () => {
    const before = process.env.TMPDIR;
    process.env.TMPDIR = dir;
    onTestFinished(() => {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    });
    const read = await withPiped(
      Readable.from(["from ", "a pipe"]),
      { name: "a", signal: never },
      async (source) => {
        expect(statSync(source.at).mode & 0o777).toBe(0o600);
        expect(statSync(dirname(source.at)).mode & 0o777).toBe(0o700);
        return readFileSync(source.at, "utf8");
      },
    );
    expect(read).toBe("from a pipe");
    const cancel = new AbortController();
    const endless = new Readable({ read: () => cancel.abort() });
    const send = vi.fn();
    await expect(withPiped(endless, { name: "a", signal: cancel.signal }, send)).rejects.toThrow("Cancelled");
    const full = new Readable({
      read() {
        this.destroy(Object.assign(new Error("ENOSPC: no space"), { code: "ENOSPC" }));
      },
    });
    await expect(withPiped(full, { name: "a", signal: never }, send)).rejects.toThrow(/no room.*Set TMPDIR/);
    expect(send).not.toHaveBeenCalled();
    expect(readdirSync(dir)).toEqual([]);
  });

  it("stop when all of them would fail", async () => {
    const upload = vi.fn(async () => {
      throw refusal(401, "unauthorized");
    });
    const sources = await sourcesOf(paths(9), undefined);
    const results = await sendAll({ upload, attach }, "WEB-1", sources, { attach: true, signal: never });
    expect(upload).toHaveBeenCalledTimes(4);
    expect(results.filter((result) => result === null)).toHaveLength(5);
  });

  it("look at every path before anything is sent", async () => {
    await expect(sourcesOf([...paths(1), join(dir, "typo")], undefined)).rejects.toThrow(
      /typo: there is no such file/,
    );
    await expect(sourcesOf([dir], undefined)).rejects.toThrow("only files can be attached");
  });
});

describe("the connection", () => {
  async function serve(handler: Parameters<typeof createServer>[1]) {
    const server = createServer(handler);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return createClient({ baseUrl, token: "key", fetch: nodeFetch }).workspace("_self").files;
  }

  it("says how large a streamed file is, and gives the answer that came before all of it was sent", async () => {
    let announced: string | undefined;
    const files = await serve((req, res) => {
      announced = req.headers["content-length"];
      req.resume();
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "too_large", message: "Too large" } }));
    });
    const path = join(dir, "big");
    writeFileSync(path, new Uint8Array(20_000_000));
    const sources = await sourcesOf([path], undefined);
    const [result] = await sendAll(files, "WEB-1", sources, { attach: true, signal: never });
    expect(result).toMatchObject({ error: { code: "too_large" } });
    expect(announced).toBe("20000000");
  });

  it("saves a file whose size and name a proxy did not pass on", async () => {
    const files = await serve((_req, res) => {
      res.writeHead(200, {
        ETag: `W/"${hashOf("Hello")}"`,
        "Content-Disposition": "attachment; filename*=UTF-8''%",
      });
      res.write("Hel");
      res.end("lo");
    });
    const file = await files.open("id");
    expect(file).toMatchObject({ name: "file", size: null, sha256: hashOf("Hello") });
    expect(await save(file, { output: dir, force: false, signal: never })).toMatchObject({ size: 5 });
  });

  it("does not follow the server elsewhere, but says where that is", async () => {
    const files = await serve((req, res) => {
      res.writeHead(308, { Location: `https://tasks.example/sub${req.url}` }).end();
    });
    const redirect = {
      code: "redirect",
      message: expect.stringMatching(/tasks\.example.*taskboard login --url https:\/\/tasks\.example\/sub$/),
    };
    await expect(files.open("id")).rejects.toMatchObject(redirect);
    const [path] = [join(dir, "a.txt")];
    writeFileSync(path, "x");
    const sources = await sourcesOf([path], undefined);
    const [result] = await sendAll(files, "WEB-1", sources, { attach: true, signal: never });
    expect(result).toMatchObject({ error: redirect });
  });

  it("notices a download that breaks off", async () => {
    const files = await serve((_req, res) => {
      res.writeHead(200, {
        "Content-Length": 100,
        "Content-Disposition": "attachment; filename*=UTF-8''a.txt",
      });
      res.write("half");
      setTimeout(() => res.destroy(), 20);
    });
    const file = await files.open("id");
    await expect(save(file, { output: dir, force: false, signal: never })).rejects.toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });
});

it("shows names and sizes that a terminal can show", () => {
  expect(printable("a\u001b]0;x\u0007\u202Eb\u009b\n")).toBe("a\ufffd]0;x\ufffd\ufffdb\ufffd\ufffd");
  expect([0, 1023, 1536, 12 * 1024 ** 2, 3 * 1024 ** 3].map(formatBytes)).toEqual([
    "0 B",
    "1023 B",
    "1.5 KB",
    "12 MB",
    "3 GB",
  ]);
});
