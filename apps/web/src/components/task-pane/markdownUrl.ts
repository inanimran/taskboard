const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const SAFE_IMAGE_PROTOCOLS = new Set(["http:", "https:"]);

/** The address if it is one that may be opened, else an empty string. */
export function sanitizeMarkdownUrl(url: string, allowMailto = true): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  // Reject protocol-relative URLs like //evil.example/path, and their backslash forms
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.startsWith("\\")) return "";
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const allowed = allowMailto ? SAFE_LINK_PROTOCOLS : SAFE_IMAGE_PROTOCOLS;
    return allowed.has(parsed.protocol) ? trimmed : "";
  } catch {
    return "";
  }
}
