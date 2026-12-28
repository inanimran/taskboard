const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const SAFE_IMAGE_PROTOCOLS = new Set(["http:", "https:"]);
const PLACEHOLDER_ORIGIN = "http://placeholder.invalid";
const PLACEHOLDER_BASE = `${PLACEHOLDER_ORIGIN}/`;

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** The address if it is one that may be opened, else an empty string. */
export function sanitizeMarkdownUrl(url: string, allowMailto = true): string {
  if (hasControlCharacter(url)) return "";
  const trimmed = url.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("#")) return trimmed;
  // Local paths, including those with backslashes, must resolve to the page's own origin.
  if (trimmed.startsWith("/")) {
    try {
      return new URL(trimmed, PLACEHOLDER_BASE).origin === PLACEHOLDER_ORIGIN ? trimmed : "";
    } catch {
      return "";
    }
  }
  if (trimmed.startsWith("\\")) return "";
  try {
    const parsed = new URL(trimmed);
    const allowed = allowMailto ? SAFE_LINK_PROTOCOLS : SAFE_IMAGE_PROTOCOLS;
    return allowed.has(parsed.protocol) ? trimmed : "";
  } catch {
    return "";
  }
}
