import type { TaskFile } from "@taskboard/client";
import { FILE_PATH } from "@taskboard/core/browser";

/** Addresses and names of uploaded files, and which of them a paste or a drag brings along. */

const FILE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The id of the uploaded file an address in a text stands for; null for every other address. */
export function fileIdOf(url: string, origin: string = globalThis.location?.origin ?? ""): string | null {
  const path = origin && url.startsWith(`${origin}/`) ? url.slice(origin.length) : url;
  if (!path.startsWith(FILE_PATH)) return null;
  const id = path.slice(FILE_PATH.length);
  return FILE_ID.test(id) ? id.toLowerCase() : null;
}

/** The same address in every workspace: the server finds out which one a file is in. */
export const originalUrl = (id: string) => `${FILE_PATH}${id}`;
export const previewUrl = (id: string) => `${FILE_PATH}${id}?preview=true`;
export const downloadUrl = (id: string) => `${FILE_PATH}${id}?download=true`;

const UNITS = ["KB", "MB", "GB", "TB"];

/** "128 KB", "1.4 MB". */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1023.5 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit > 0 ? Number(value.toFixed(1)) : Math.round(value)} ${UNITS[unit]}`;
}

/** "PNG", "PDF": from the end of the name, which says more than what the server can tell. */
export function typeText({ name, contentType }: Pick<TaskFile, "name" | "contentType">): string {
  const ending = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  if (ending) return ending.toUpperCase();
  const kind = /\/(?:x-)?([a-z0-9]+)$/.exec(contentType)?.[1];
  return !kind || contentType === "application/octet-stream" ? "File" : kind.toUpperCase();
}

export const isVideo = (contentType: string) => contentType.startsWith("video/");
export const isAudio = (contentType: string) => contentType.startsWith("audio/");
export const isImage = (contentType: string) => contentType.startsWith("image/");

/**
 * The files to take from a paste. Text wins: a table or a page copied elsewhere comes with a picture of
 * itself. Files copied on a computer come with their names as text, which are of no use then.
 */
export function filesToPaste(data: Pick<DataTransfer, "files" | "getData">): File[] {
  const files = [...data.files];
  if (files.length === 0) return [];
  const names = new Set(files.map(({ name }) => name));
  const lines = data
    .getData("text/plain")
    .split(/\r\n?|\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const isOnlyNames = lines.every((line) => names.has(line.split(/[\\/]/).at(-1) ?? ""));
  if (!isOnlyNames) return [];
  const html = data.getData("text/html");
  if (!html || lines.length > 0) return files;
  const text = new DOMParser().parseFromString(html, "text/html").body.textContent ?? "";
  return text.trim() ? [] : files;
}

export const hasFiles = (data: DataTransfer | null): boolean => Boolean(data?.types.includes("Files"));

/** What was dropped, without the folders, whose contents a browser does not hand over as files. */
export function droppedFiles(data: DataTransfer): { files: File[]; folders: string[] } {
  const files: File[] = [];
  const folders: string[] = [];
  for (const item of data.items) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile();
    if (entry?.isDirectory) folders.push(entry.name);
    else if (file) files.push(file);
  }
  return { files, folders };
}
