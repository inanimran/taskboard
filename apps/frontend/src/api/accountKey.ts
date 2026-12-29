import type { Me } from "./me";

/** Who the stored browser data belongs to; null when nobody is signed in. */
export function accountKeyOf(me: Me | null | undefined): string | null {
  if (me?.user) return `user:${me.user.id}`;
  if (me?.token) return `token:${me.token.id}`;
  return null;
}

/** The signed-in tree's key: a new account changes it, while a signed-out gap keeps the last one. */
export function keptAccountKey(previous: string | null, me: Me | null | undefined): string | null {
  return accountKeyOf(me) ?? previous;
}
