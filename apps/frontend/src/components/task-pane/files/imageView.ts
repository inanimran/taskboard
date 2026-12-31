import type { TaskFile } from "@taskboard/client";
import { useSyncExternalStore } from "react";
import { onScopeLost } from "../../../api/scope";
import { onDraftsCleared } from "../drafts";

/** The image that is shown large, and the ones the arrow keys go to from there. */
export type ImageView = { images: readonly TaskFile[]; at: number };

let view: ImageView | null = null;
const listeners = new Set<() => void>();

function set(next: ImageView | null): void {
  view = next;
  for (const listener of listeners) listener();
}

export function openImage(file: TaskFile, images: readonly TaskFile[] = []): void {
  const at = images.findIndex(({ id }) => id === file.id);
  set(at >= 0 ? { images, at } : { images: [file], at: 0 });
}
export const closeImage = (): void => set(null);

export function stepImage(by: number): void {
  if (!view) return;
  const at = view.at + by;
  if (at >= 0 && at < view.images.length) set({ ...view, at });
}

// Nobody else may find it open.
onDraftsCleared(closeImage);
onScopeLost(closeImage);

export const useImageView = (): ImageView | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => view,
  );
