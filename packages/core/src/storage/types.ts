import { ServiceError } from "@taskboard/platform/errors";

export const STORAGE_KINDS = ["local", "s3"] as const;
export type StorageKind = (typeof STORAGE_KINDS)[number];

export type Upload = {
  key: string;
  body: AsyncIterable<Uint8Array>;
  /** Bytes to expect, when they are known. */
  size: number | null;
  signal?: AbortSignal | undefined;
};

export type Stored = { size: number; sha256: string };
/** The first and the last byte to read. */
export type ByteRange = { first: number; last: number };
/** `size` is what comes, so with a range not that of the file. */
export type Download = { size: number; stream: ReadableStream<Uint8Array> };

/**
 * A place for files. A file is written once under its key and never changes. Contents only pass
 * through: a file is never in memory as a whole.
 */
export interface FileStorage {
  readonly kind: StorageKind;
  /** Keeps the whole file, safe from a power cut, or fails and leaves nothing behind. */
  put(upload: Upload): Promise<Stored>;
  /** Null when there is no such file. With `range`, only these bytes of it, which must be there. */
  get(key: string, range?: ByteRange): Promise<Download | null>;
  /** Also succeeds when the file is gone already. */
  delete(key: string): Promise<void>;
  /** Fails with words for whoever set it up when files cannot be written and removed here. */
  check(): Promise<void>;
}

const KEY = /^w\/[A-Za-z0-9_-]{1,64}\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f-]{36}(\.preview)?$/;

/** Where a file is kept. The two levels of folders keep each of them short. */
export const storageKeyOf = (workspaceId: string, id: string): string =>
  `w/${workspaceId}/${id.slice(0, 2)}/${id.slice(2, 4)}/${id}`;

export const previewKeyOf = (key: string): string => `${key}.preview`;

/** Keys become paths, so nothing but one of ours may ever get there. */
export function assertStorageKey(key: string): void {
  if (!KEY.test(key)) throw new Error("This is not a storage key");
}

export const storageFull = () =>
  new ServiceError("storage_full", "The server has no space left for files. Nothing was saved.");

export const storageNotSetUp = () =>
  new ServiceError("unavailable", "This file is in a storage that this server is not set up for any more.");

export const storageUnavailable = (cause?: unknown) => {
  const error = new ServiceError("unavailable", "The storage for files does not answer. Try again later.");
  if (cause !== undefined) error.cause = cause;
  return error;
};
