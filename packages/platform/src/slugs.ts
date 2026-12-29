import { ServiceError } from "./errors";

const MAX_SLUG_LENGTH = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * Names no workspace can have, because `/<slug>` would hide a page of the web app or an address of
 * the server, or read like one. The only list: a new top-level address has to be added here first.
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // Pages of the web app.
  "login",
  "link",
  "boards",
  "calendar",
  "activity",
  "trash",
  "settings",
  // Addresses of the server.
  "api",
  "mcp",
  "healthz",
  "assets",
  // Kept free for what may come.
  "about",
  "account",
  "accounts",
  "admin",
  "app",
  "auth",
  "docs",
  "events",
  "favicon",
  "files",
  "help",
  "home",
  "invite",
  "join",
  "list",
  "log",
  "logout",
  "me",
  "metrics",
  "new",
  "people",
  "profile",
  "public",
  "search",
  "server",
  "setup",
  "signup",
  "static",
  "status",
  "system",
  "tasks",
  "users",
  "workspace",
  "workspaces",
]);

/** The slug as it is stored, or a plain message about what is wrong with it. */
export function validateSlug(slug: string): string {
  const value = slug.trim().toLowerCase();
  if (!value) throw new ServiceError("invalid", "Enter an address");
  if (value.length > MAX_SLUG_LENGTH) {
    throw new ServiceError("invalid", `The address must be at most ${MAX_SLUG_LENGTH} characters`);
  }
  if (!SLUG.test(value)) {
    throw new ServiceError("invalid", "Use only the letters a to z, numbers, and dashes between them");
  }
  // Requests name a workspace by its address or its id, so neither may look like the other.
  if (UUID.test(value)) throw new ServiceError("invalid", "The address can't look like an id");
  if (RESERVED_SLUGS.has(value)) {
    throw new ServiceError("invalid", `The address can't be "${value}"`);
  }
  return value;
}

/** A valid slug that reads like the name: "Müller & Co" becomes "muller-co". */
export function slugFor(name: string): string {
  const plain = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_SLUG_LENGTH - 2)
    .replace(/^-+|-+$/g, "");
  if (!plain) return "main";
  return RESERVED_SLUGS.has(plain) || UUID.test(plain) ? `${plain}-1` : plain;
}
