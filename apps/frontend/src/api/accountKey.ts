import type { MeResponse } from "@taskboard/client";

/** Who the stored browser data belongs to; null when nobody is signed in. */
export function accountKeyOf(me: MeResponse | null | undefined): string | null {
  if (me?.user) return `user:${me.user.id}`;
  if (me?.token) return `token:${me.token.id}`;
  return null;
}
