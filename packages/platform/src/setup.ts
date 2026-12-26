import { randomInt, timingSafeEqual } from "node:crypto";

/** No 0/O, 1/I/L or U, so the code is easy to read from logs and type back. */
const SETUP_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
const SETUP_CODE_LENGTH = 8;

/** A fresh XXXX-XXXX setup code. */
export function generateSetupCode(): string {
  let raw = "";
  for (let i = 0; i < SETUP_CODE_LENGTH; i++) {
    raw += SETUP_CODE_ALPHABET[randomInt(SETUP_CODE_ALPHABET.length)];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** Upper case with spaces and dashes removed, as typed by a person. */
export function normalizeSetupCode(input: string): string {
  return input.replace(/[\s-]+/g, "").toUpperCase();
}

/** Constant-time comparison of the setup code, ignoring case, spaces and dashes. */
export function setupCodesMatch(expected: string, input: string): boolean {
  const a = Buffer.from(normalizeSetupCode(expected));
  const b = Buffer.from(normalizeSetupCode(input));
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
