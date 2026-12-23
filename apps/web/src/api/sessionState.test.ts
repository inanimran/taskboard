import { TaskboardApiError } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { errorMessage } from "./client";
import { idempotencyDecision } from "./idempotency";
import { classifySession, isServerUnreachable, isUnauthorizedError } from "./sessionState";

const user = { id: "u1", username: "alex", createdAt: "2026-01-01T00:00:00.000Z" };
const token = { id: "t1", name: "agent", prefix: "tb_" };

describe("session state", () => {
  it("treats a confirmed user or token as signed in", () => {
    expect(classifySession({ user, token: null }, null)).toBe("authenticated");
    expect(classifySession({ user: null, token }, null)).toBe("authenticated");
  });

  it("treats a local sign-out as signed out", () => {
    expect(classifySession(null, null)).toBe("signed-out");
    expect(classifySession({ user: null, token: null }, null)).toBe("signed-out");
  });

  it("shows login only for a real 401", () => {
    const unauthorized = new TaskboardApiError(401, "unauthorized", "Authentication required");
    expect(isUnauthorizedError(unauthorized)).toBe(true);
    expect(isServerUnreachable(unauthorized)).toBe(false);
    expect(classifySession(undefined, unauthorized)).toBe("unauthorized");
  });

  it("tells a missing server apart from a 401", () => {
    const offline = new TaskboardApiError(0, "network", "Failed to fetch");
    const serverError = new TaskboardApiError(503, "unavailable", "Service unavailable");
    expect(isUnauthorizedError(offline)).toBe(false);
    expect(isUnauthorizedError(serverError)).toBe(false);
    expect(isServerUnreachable(offline)).toBe(true);
    expect(classifySession(undefined, offline)).toBe("unreachable");
    expect(classifySession(undefined, serverError)).toBe("unreachable");
  });

  it("keeps a confirmed session when a refetch fails", () => {
    const offline = new TaskboardApiError(0, "network", "Failed to fetch");
    expect(classifySession({ user, token: null }, offline)).toBe("authenticated");
  });

  it("is still checking before any answer", () => {
    expect(classifySession(undefined, null)).toBe("checking");
  });
});

describe("idempotency recovery", () => {
  const conflict = new TaskboardApiError(409, "idempotency_conflict", "already used");
  const gone = new TaskboardApiError(409, "idempotency_gone", "no longer available");

  it("retries a conflict once and makes a new key after gone", () => {
    expect(idempotencyDecision(conflict, false)).toBe("retry");
    expect(idempotencyDecision(conflict, true)).toBe("fail");
    expect(idempotencyDecision(gone, false)).toBe("gone");
    expect(idempotencyDecision(gone, true)).toBe("gone");
    expect(idempotencyDecision(new TaskboardApiError(409, "conflict", "other"), false)).toBe("fail");
    expect(idempotencyDecision(new TaskboardApiError(0, "network", "offline"), false)).toBe("fail");
  });
});

describe("error messages", () => {
  it("replaces browser network errors and keeps server messages", () => {
    const offline = new TaskboardApiError(0, "network", "Failed to fetch");
    expect(errorMessage(offline, "fallback")).toBe("Can't reach the server. Check your connection.");
    expect(errorMessage(new Error("Load failed"), "fallback")).toBe(
      "Can't reach the server. Check your connection.",
    );
    expect(errorMessage(new TaskboardApiError(403, "forbidden", "Not allowed"), "fallback")).toBe(
      "Not allowed",
    );
    expect(errorMessage("unknown", "fallback")).toBe("fallback");
    expect(errorMessage(offline)).toBe("Can't reach the server. Check your connection.");
    expect(errorMessage("unknown")).toBeUndefined();
  });
});
