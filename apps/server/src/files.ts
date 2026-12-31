import type { FilesConfig } from "@taskboard/config";
import { FileStore, Storages } from "@taskboard/core";
import { log } from "./log";
import { loadPreviews } from "./previews";

/**
 * The files of this server as the settings say. Fails when they cannot be kept where new ones go; a
 * folder that is missing is a mistake to correct at once. A bucket may just not answer right now, so
 * that only leaves a line in the log.
 */
export async function openFiles(config: FilesConfig): Promise<FileStore> {
  const { storage, local, s3, maxFileBytes, workspaceBytes } = config;
  const storages = new Storages({ storage, local, s3 });
  const tell = (err: unknown) =>
    log.warn({ component: "files" }, err instanceof Error ? err.message : String(err));
  if (local) {
    const checked = storages.of("local").check();
    await (storage === "local" ? checked : checked.catch(tell));
  }
  if (s3) void storages.of("s3").check().catch(tell);
  const makePreview = storage
    ? await loadPreviews().catch((err: unknown) => {
        log.error({ component: "files", err }, "images get no previews: the image library does not load");
        return undefined;
      })
    : undefined;
  return new FileStore({
    storages,
    maxFileBytes,
    workspaceBytes,
    ...(makePreview ? { makePreview } : {}),
    onError: (message, err) => log.error({ component: "files", err }, message),
  });
}
