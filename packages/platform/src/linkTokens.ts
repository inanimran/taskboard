import { randomBytes, randomUUID } from "node:crypto";
import type { passwordResetLinks, workspaceInvites } from "@taskboard/database/schema";
import { and, eq, gt, isNull } from "drizzle-orm";
import { ServiceError } from "./errors";
import { hashToken } from "./hash";

const DAY_MS = 24 * 60 * 60 * 1000;
const LINK_TTL_DAYS = 7;

type LinkTable = typeof passwordResetLinks | typeof workspaceInvites;

/** Any dead or no-longer-allowed link, so callers can tell a bad token from a form mistake. */
export class InvalidLinkError extends ServiceError {
  constructor() {
    super("invalid", "That link is invalid or has expired");
    this.name = "InvalidLinkError";
  }
}

/** A new link: the token to show once, and what every kind of link stores about it. */
export function newLink(now: Date) {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    row: {
      id: randomUUID(),
      tokenHash: hashToken(token),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + LINK_TTL_DAYS * DAY_MS).toISOString(),
    },
  };
}

/** Neither used nor revoked. */
export function linkIsOpen(table: LinkTable) {
  return and(isNull(table.usedAt), isNull(table.revokedAt));
}

export function linkWithToken(table: LinkTable, rawToken: string, now: Date) {
  return and(
    eq(table.tokenHash, hashToken(rawToken)),
    linkIsOpen(table),
    gt(table.expiresAt, now.toISOString()),
  );
}
