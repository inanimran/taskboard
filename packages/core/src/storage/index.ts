import { LocalStorage } from "./local";
import { type S3Options, S3Storage } from "./s3";
import { type FileStorage, type StorageKind, storageNotSetUp } from "./types";

export {
  type ByteRange,
  type Download,
  type FileStorage,
  previewKeyOf,
  type StorageKind,
  type Stored,
  storageFull,
  storageKeyOf,
  type Upload,
} from "./types";

export type StorageOptions = {
  /** Where new files go; null when files are off. */
  storage: StorageKind | null;
  local: { dir: string } | null;
  s3: S3Options | null;
};

/** The places for files that are set up. Each file says itself in which one it is. */
export class Storages {
  private readonly places = new Map<StorageKind, FileStorage>();
  /** Where new files go; null when files are off. */
  readonly active: FileStorage | null;

  constructor({ storage, local, s3 }: StorageOptions, others: FileStorage[] = []) {
    if (local) this.places.set("local", new LocalStorage(local.dir));
    if (s3) this.places.set("s3", new S3Storage(s3));
    for (const place of others) this.places.set(place.kind, place);
    this.active = storage ? (this.places.get(storage) ?? null) : null;
  }

  /** Whether files can be read from anywhere at all. */
  get isEmpty(): boolean {
    return this.places.size === 0;
  }

  has(kind: StorageKind): boolean {
    return this.places.has(kind);
  }

  /** The place a file is in, which may have been taken out of the settings since. */
  of(kind: StorageKind): FileStorage {
    const place = this.places.get(kind);
    if (!place) throw storageNotSetUp();
    return place;
  }

  async removeUnfinished(now: Date): Promise<number> {
    const local = this.places.get("local");
    return local instanceof LocalStorage ? await local.removeUnfinished(now) : 0;
  }
}
