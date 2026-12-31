const MAX_LENGTH = 200;
const FALLBACK = "file";

/** Characters that change how the ones around them are shown, so that a name could pass for another. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

/**
 * A name that is safe to show and to save a file under: without a path, invisible characters or a dot
 * at its start, and not too long. Its ending stays.
 */
export function cleanFileName(raw: string): string {
  const base = raw.normalize("NFC").split(/[\\/]/).at(-1) ?? "";
  const name = base
    .replace(/\s+/g, " ")
    .replace(HIDDEN, "")
    .replace(/^[\s.]+|[\s.]+$/g, "");
  if (!name) return FALLBACK;
  const characters = [...name];
  if (characters.length <= MAX_LENGTH) return name;
  const ending = /\.[^. ]{1,16}$/.exec(name)?.[0] ?? "";
  return characters.slice(0, MAX_LENGTH - [...ending].length).join("") + ending;
}
