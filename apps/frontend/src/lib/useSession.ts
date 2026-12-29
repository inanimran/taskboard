import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { accountKeyOf } from "../api/accountKey";
import { useMe } from "../api/hooks";
import type { Me } from "../api/me";
import { classifySession } from "../api/sessionState";
import { nextFromHere } from "./places";

/** Who is signed in, for the pages that show nothing before that is known. Everybody else goes to login. */
export function useSession(): {
  me: Me | null;
  account: string | null;
  state: "ready" | "waiting" | "unreachable";
  retry: () => void;
  retrying: boolean;
} {
  const { data: me, error, refetch } = useMe();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);
  const session = classifySession(me, error);

  useEffect(() => {
    // Only a real 401 (or signing out here) goes to login; a missing server is waited for.
    if (session !== "signed-out" && session !== "unauthorized") return;
    const next = session === "unauthorized" ? nextFromHere() : undefined;
    void navigate({ to: "/login", search: { next }, replace: true });
  }, [session, navigate]);

  const retry = useCallback(() => {
    setRetrying(true);
    void refetch().finally(() => setRetrying(false));
  }, [refetch]);

  return {
    me: me ?? null,
    account: accountKeyOf(me),
    state: session === "authenticated" ? "ready" : session === "unreachable" ? "unreachable" : "waiting",
    retry,
    retrying,
  };
}
