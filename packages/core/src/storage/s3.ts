import { createHash, randomUUID } from "node:crypto";
import { ServiceError } from "@taskboard/platform/errors";
import { AwsV4Signer } from "aws4fetch";
import {
  assertStorageKey,
  type ByteRange,
  type Download,
  type FileStorage,
  type Stored,
  storageFull,
  storageUnavailable,
  type Upload,
} from "./types";

export type S3Options = {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Empty, or ends with a slash. */
  prefix: string;
};

const MIB = 1024 * 1024;
/** The least that S3 takes as a part, other than the last one. */
const MIN_PART = 5 * MIB;
const MAX_PARTS = 10_000;
/** Memory for parts of all uploads together. */
const PART_MEMORY = 256 * MIB;
/** How often a request is sent when the service fails or does not answer. */
const TRIES = 3;
const RETRY_PAUSE_MS = 300;
const TIMEOUT_MS = 30_000;
/** The slowest connection to the service that a part still gets through on. */
const SLOWEST_BYTES_PER_MS = 64;

/** How long a download may stand still. Only counted while somebody waits for the next piece. */
const STALL_MS = 60_000;

const tooLargeToGuess = () =>
  new ServiceError("too_large", "This file is too large to send without saying its size first");

function untilStalled(body: ReadableStream<Uint8Array>, stallMs: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  const next = () =>
    new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("S3 stopped in the middle of a file")), stallMs);
      reader
        .read()
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
  return new ReadableStream(
    {
      async pull(controller) {
        try {
          const { done, value } = await next();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (err) {
          void reader.cancel(err).catch(() => {});
          throw storageUnavailable(err);
        }
      },
      cancel: (reason) => reader.cancel(reason),
    },
    { highWaterMark: 0 },
  );
}

const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

/** For a size nobody knows, as from a pipe: up to 156 GB, with little memory for each. */
const UNKNOWN_PART = 16 * MIB;

/**
 * How large the parts are: all alike, which some services insist on, and large enough to stay within the
 * number of parts.
 */
export function partSizeOf(size: number | null): number {
  if (size === null) return UNKNOWN_PART;
  return Math.max(MIN_PART, Math.ceil(size / MAX_PARTS / MIB) * MIB);
}

type Request = {
  method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE";
  key: string;
  query?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer>;
  range?: ByteRange | undefined;
  signal?: AbortSignal | undefined;
};

/** What the service said when it refused, without anything that belongs to a file. */
class S3Error extends Error {
  constructor(
    readonly status: number,
    readonly s3Code: string,
  ) {
    super(`S3 answered ${status}${s3Code ? ` ${s3Code}` : ""}`);
    this.name = "S3Error";
  }
}

const tagOf = (xml: string, tag: string): string =>
  new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml)?.[1]?.replaceAll("&quot;", '"') ?? "";

/** Files in a bucket of S3 or a service that works the same way. */
export class S3Storage implements FileStorage {
  readonly kind = "s3";
  private memory = 0;

  constructor(
    private readonly options: S3Options,
    private readonly stallMs = STALL_MS,
  ) {}

  private urlOf(key: string, query: Record<string, string> = {}): URL {
    const { endpoint, bucket, forcePathStyle, prefix } = this.options;
    const url = new URL(endpoint);
    if (forcePathStyle) url.pathname = `/${bucket}/${prefix}${key}`;
    else {
      url.hostname = `${bucket}.${url.hostname}`;
      url.pathname = `/${prefix}${key}`;
    }
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    return url;
  }

  /** Sends a signed request, again when that may help, and answers with what was not a failure. */
  private async send({ method, key, query, body, range, signal }: Request): Promise<Response> {
    const url = this.urlOf(key, query).toString();
    const headers = {
      "x-amz-content-sha256": sha256(body ?? ""),
      ...(range ? { range: `bytes=${range.first}-${range.last}` } : {}),
    };
    const timeoutMs = TIMEOUT_MS + (body?.byteLength ?? 0) / SLOWEST_BYTES_PER_MS;
    const { accessKeyId, secretAccessKey, region } = this.options;
    for (let attempt = 1; ; attempt += 1) {
      let failure: unknown;
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new Error("S3 did not answer in time")), timeoutMs);
      try {
        const signer = new AwsV4Signer({
          ...{ method, url, headers, accessKeyId, secretAccessKey, region },
          service: "s3",
          ...(body ? { body } : {}),
        });
        const signed = await signer.sign();
        const response = await fetch(signed.url, {
          method,
          headers: signed.headers,
          ...(body ? { body } : {}),
          signal: signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal,
        });
        // The answer to a download is still on its way, and may take as long as whoever reads it.
        if (response.ok && method === "GET") return response;
        const text = await response.text();
        if (response.ok) return new Response(text || null, { status: 200, headers: response.headers });
        const error = new S3Error(response.status, tagOf(text, "Code"));
        if (response.status < 500 && response.status !== 429 && response.status !== 408) throw error;
        failure = error;
      } catch (err) {
        if (signal?.aborted) throw signal.reason;
        if (err instanceof S3Error) throw err;
        failure = err;
      } finally {
        clearTimeout(timer);
      }
      if (attempt >= TRIES) throw failure;
      await new Promise((resolve) => setTimeout(resolve, RETRY_PAUSE_MS * 2 ** (attempt - 1)));
    }
  }

  /** The error for somebody who uses the server; the log gets the cause. */
  private readonly explained = (err: unknown): unknown => {
    if (err instanceof S3Error) {
      const isFull = err.status === 507 || /Quota|StorageFull|InsufficientStorage/i.test(err.s3Code);
      return isFull ? storageFull() : storageUnavailable(err);
    }
    // `fetch` fails with a TypeError when there is no connection.
    return err instanceof TypeError || (err as Error | undefined)?.message === "S3 did not answer in time"
      ? storageUnavailable(err)
      : err;
  };

  /** Takes memory for parts. One upload alone always gets it, however large its parts have to be. */
  private reserve(bytes: number): void {
    if (bytes > 0 && this.memory > 0 && this.memory + bytes > PART_MEMORY) {
      throw new ServiceError("busy", "Too many uploads at the moment. Try again in a minute.");
    }
    this.memory += bytes;
  }

  async put({ key, body, size, signal }: Upload): Promise<Stored> {
    assertStorageKey(key);
    const hash = createHash("sha256");
    const tags: string[] = [];
    let uploadId = "";
    let isSent = false;
    let total = 0;
    let filled = 0;
    let part = new Uint8Array(0);
    const nextPart = () => {
      const bytes = Math.min(partSizeOf(size), size ?? Number.POSITIVE_INFINITY);
      filled = 0;
      if (bytes === part.byteLength) return;
      this.reserve(bytes - part.byteLength);
      part = new Uint8Array(bytes);
    };
    const sendPart = async () => {
      if (tags.length === MAX_PARTS) throw tooLargeToGuess();
      if (!uploadId) {
        const started = await this.send({ method: "POST", key, query: { uploads: "" }, signal });
        uploadId = tagOf(await started.text(), "UploadId");
        if (!uploadId) throw new S3Error(started.status, "NoUploadId");
      }
      const query = { partNumber: String(tags.length + 1), uploadId };
      const answer = await this.send({ method: "PUT", key, query, body: part.subarray(0, filled), signal });
      tags.push(answer.headers.get("etag") ?? "");
      nextPart();
    };
    try {
      nextPart();
      for await (const chunk of body) {
        signal?.throwIfAborted();
        hash.update(chunk);
        total += chunk.byteLength;
        if (size !== null && total > size) throw new Error("More arrived than was announced");
        for (let at = 0; at < chunk.byteLength; ) {
          // Only once there is more: the last part is the one that may be small.
          if (filled === part.byteLength) await sendPart();
          const taken = chunk.subarray(at, at + part.byteLength - filled);
          part.set(taken, filled);
          filled += taken.byteLength;
          at += taken.byteLength;
        }
      }
      signal?.throwIfAborted();
      if (!uploadId) {
        isSent = true;
        await this.send({ method: "PUT", key, body: part.subarray(0, filled), signal });
      } else {
        if (filled) await sendPart();
        await this.complete(key, uploadId, tags, total);
      }
      return { size: total, sha256: hash.digest("hex") };
    } catch (err) {
      const undo = uploadId
        ? this.send({ method: "DELETE", key, query: { uploadId } })
        : isSent
          ? this.delete(key)
          : Promise.resolve();
      // What is left then goes with the clean-up of unfinished uploads.
      await undo.catch(() => {});
      throw this.explained(err);
    } finally {
      this.memory -= part.byteLength;
    }
  }

  private async complete(key: string, uploadId: string, tags: string[], size: number): Promise<void> {
    const parts = tags.map((tag, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${tag}</ETag></Part>`);
    const xml = `<CompleteMultipartUpload>${parts.join("")}</CompleteMultipartUpload>`;
    try {
      const body = new TextEncoder().encode(xml);
      const answer = await this.send({ method: "POST", key, query: { uploadId }, body });
      // It answers 200 before it is done, and may still say that it failed.
      const text = await answer.text();
      if (/<Error>/.test(text)) throw new S3Error(500, tagOf(text, "Code"));
    } catch (err) {
      // Sent twice because the first answer got lost: then the upload is gone, and the file is there.
      const isGone = err instanceof S3Error && err.status === 404;
      if (!isGone || (await this.sizeOf(key)) !== size) throw err;
    }
  }

  private async sizeOf(key: string): Promise<number | null> {
    const answer = await this.send({ method: "HEAD", key });
    return Number(answer.headers.get("content-length") ?? Number.NaN);
  }

  async get(key: string, range?: ByteRange): Promise<Download | null> {
    assertStorageKey(key);
    try {
      const { body, headers, status } = await this.send({ method: "GET", key, range });
      if (range && status !== 206) throw new Error("S3 did not answer with a part of the file");
      const stream = untilStalled(body ?? new Blob([]).stream(), this.stallMs);
      return { size: Number(headers.get("content-length")), stream };
    } catch (err) {
      if (err instanceof S3Error && err.status === 404) return null;
      throw this.explained(err);
    }
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    try {
      await this.send({ method: "DELETE", key });
    } catch (err) {
      if (!(err instanceof S3Error && err.status === 404)) throw this.explained(err);
    }
  }

  async check(): Promise<void> {
    const key = `w/check/00/00/${randomUUID()}`;
    try {
      await this.send({ method: "PUT", key, body: new Uint8Array([1]) });
      await this.send({ method: "DELETE", key });
    } catch (err) {
      const { bucket, endpoint } = this.options;
      const why = err instanceof S3Error ? err.message : String((err as Error).cause ?? err);
      throw new Error(`S3: cannot write to the bucket ${bucket} at ${endpoint}: ${why}`);
    }
  }
}
