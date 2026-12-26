import { ServiceError } from "@taskboard/platform/errors";

/**
 * Linear-style task identifier rules: a board holds a short uppercase key (`WEB`) and hands every
 * task the next number, so a task reads `${key}-${number}`. These helpers are pure; uniqueness and
 * the counter live in services.
 */

const FALLBACK_KEY = "TSK";

/** Uppercase A-Z0-9, starts with a letter, 2-5 characters. */
export const BOARD_KEY_RE = /^[A-Z][A-Z0-9]{1,4}$/;

/** Trims and uppercases a supplied key, then validates its shape. */
export function normalizeBoardKey(raw: string): string {
  const key = raw.trim().toUpperCase();
  if (!BOARD_KEY_RE.test(key)) {
    throw new ServiceError("invalid", "key: use 2-5 uppercase letters or digits, starting with a letter");
  }
  return key;
}

/**
 * Derive a 2-5 character uppercase board key from a board name.
 * - Multi-word names: initials of words (e.g. "Client Onboarding" -> "CO")
 * - Single-word names: first 3 characters (e.g. "Website" -> "WEB", "Ops" -> "OPS")
 * - Short single-character words are padded (e.g. "X" -> "XX")
 */
export function suggestBoardKey(name: string): string {
  const words = name.match(/[A-Za-z0-9]+/g) ?? [];

  if (words.length >= 2) {
    const initials = words
      .map((w) => w.slice(0, 1).toUpperCase())
      .join("")
      .replace(/^[^A-Z]+/, "");
    if (initials.length >= 2) return initials.slice(0, 5);
  }

  // Single word, or a multi-word name whose initials yielded fewer than 2 valid characters
  // (e.g. "2026 Website").
  const wordWithLetter = words.find((w) => /[A-Za-z]/.test(w));
  if (!wordWithLetter) return FALLBACK_KEY;

  const cleaned = wordWithLetter.toUpperCase().replace(/^[^A-Z]+/, "");
  if (!cleaned) return FALLBACK_KEY;
  if (cleaned.length === 1) return cleaned + cleaned;
  return cleaned.slice(0, 3);
}

export const taskIdentifierOf = (key: string, number: number) => `${key}-${number}`;

/**
 * Parses a typed identifier into its canonical parts: `WEB-12`, `web-12`, `web12` and `web 12` all
 * mean board WEB, number 12. Returns null for anything that is not identifier-shaped.
 */
export function parseTaskIdentifier(raw: string): { key: string; number: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const sep = /^([A-Za-z][A-Za-z0-9]{1,4})[-\s]+0*([1-9]\d{0,5})$/.exec(trimmed);
  if (sep) {
    const key = sep[1];
    const number = sep[2];
    if (!key || !number) return null;
    return { key: key.toUpperCase(), number: Number(number) };
  }

  const compact = /^([A-Za-z]{2,5})0*([1-9]\d{0,5})$/.exec(trimmed);
  if (compact) {
    const key = compact[1];
    const number = compact[2];
    if (!key || !number) return null;
    return { key: key.toUpperCase(), number: Number(number) };
  }

  return null;
}
