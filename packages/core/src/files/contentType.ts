/** How much of the start of a file `contentTypeOf` wants to see. */
export const HEAD_BYTES = 4096;

/** Images that every browser shows by itself and that cannot do anything. */
const SAFE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
export const isSafeImage = (contentType: string): boolean => SAFE_IMAGES.has(contentType);

/** What can be read as text, also when a browser would make something else of it. */
export const isText = (contentType: string): boolean =>
  contentType.startsWith("text/") || contentType === "image/svg+xml";

const UNKNOWN = "application/octet-stream";

/** Types whose file starts with these bytes, from an offset on. */
const SIGNATURES: [type: string, bytes: string, at?: number][] = [
  ["image/png", "\x89PNG\r\n\x1a\n"],
  ["image/jpeg", "\xff\xd8\xff"],
  ["image/gif", "GIF87a"],
  ["image/gif", "GIF89a"],
  ["image/webp", "WEBP", 8],
  ["audio/wav", "WAVE", 8],
  ["application/pdf", "%PDF-"],
  ["application/zip", "PK\x03\x04"],
  ["video/webm", "\x1aE\xdf\xa3"],
  ["audio/ogg", "OggS"],
  ["audio/mpeg", "ID3"],
];

/** Files of the ISO media family, by the brands they say they follow. */
const BRANDS: [type: string, brands: RegExp][] = [
  ["image/avif", /avi[fs]/],
  ["image/heic", /hei[cxms]|hev[cxms]|mif1|msf1/],
  ["audio/mp4", /M4A /],
  ["video/quicktime", /qt {2}/],
];

function textTypeOf(head: Uint8Array): string | null {
  let text: string;
  try {
    // A character cut in two at the end is no reason to doubt the rest.
    text = new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
  } catch {
    return null;
  }
  // Logs have all kinds of control characters in them, but only other files have this one.
  if (text.includes("\0")) return null;
  if (/<svg[\s>]/i.test(text)) return "image/svg+xml";
  return /^\s*(<!doctype html|<html[\s>])/i.test(text) ? "text/html" : "text/plain";
}

/**
 * What a file is, from its first bytes alone: neither its name nor what the sender says about it
 * decides whether a browser may show it.
 */
export function contentTypeOf(head: Uint8Array): string {
  const start = Buffer.from(head.subarray(0, HEAD_BYTES)).toString("latin1");
  if (start.slice(4, 8) === "ftyp") {
    const length = Buffer.from(head).readUInt32BE(0);
    const brands = start.slice(8, Math.min(length, 256));
    return BRANDS.find(([, pattern]) => pattern.test(brands))?.[0] ?? "video/mp4";
  }
  const isRiff = start.startsWith("RIFF");
  const found = SIGNATURES.find(([, bytes, at = 0]) => start.startsWith(bytes, at) && (at === 0 || isRiff));
  if (found) return found[0];
  if (!head.byteLength) return UNKNOWN;
  return textTypeOf(head.subarray(0, HEAD_BYTES)) ?? UNKNOWN;
}
