import { TaskboardApiError } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import {
  classifyLinkError,
  gateLink,
  initialLinkRequest,
  initialLinkState,
  isInvalidLinkError,
  linkAddress,
  linkAnswerIsCurrent,
  nextLinkRequest,
  retryAfterSecondsFrom,
  tokenFromHash,
} from "./linkLogic";

describe("link page states", () => {
  it("starts invalid without a token and checking with one", () => {
    expect(initialLinkState("")).toBe("invalid");
    expect(initialLinkState("   ")).toBe("invalid");
    expect(initialLinkState("token")).toBe("checking");
  });

  it("splits link errors into invalid, throttled and away", () => {
    expect(classifyLinkError(new TaskboardApiError(400, "invalid", "That link is invalid"))).toEqual({
      kind: "invalid",
    });
    expect(classifyLinkError(new TaskboardApiError(422, "invalid", "bad"))).toEqual({ kind: "invalid" });
    expect(
      classifyLinkError(new TaskboardApiError(429, "throttled", "Too many", { retryAfterSeconds: 47 })),
    ).toEqual({ kind: "throttled", retryAfterSeconds: 47 });
    expect(classifyLinkError(new TaskboardApiError(429, "throttled", "Too many"))).toEqual({
      kind: "throttled",
      retryAfterSeconds: 60,
    });
    expect(classifyLinkError(new TaskboardApiError(0, "network", "Failed to fetch"))).toEqual({
      kind: "away",
    });
    expect(classifyLinkError(new TaskboardApiError(503, "unavailable", "Down"))).toEqual({
      kind: "away",
    });
  });

  it("tells an expired link from a form mistake", () => {
    expect(
      isInvalidLinkError(new TaskboardApiError(400, "invalid", "That link is invalid or has expired")),
    ).toBe(true);
    expect(
      isInvalidLinkError(new TaskboardApiError(400, "invalid", "password must be at least 8 characters")),
    ).toBe(false);
    expect(isInvalidLinkError(new TaskboardApiError(409, "conflict", "That username is already taken"))).toBe(
      false,
    );
  });

  const invite = { kind: "invite", workspaceName: "Work", role: "member" } as const;

  it("checks the link before the signed-in gate", () => {
    expect(gateLink(null, "inan")).toEqual({ kind: "invalid" });
    expect(gateLink(invite, null)).toEqual({ kind: "invite" });
    expect(gateLink({ kind: "reset", username: "alex" }, null)).toEqual({
      kind: "reset",
      username: "alex",
    });
  });

  it("sends an already signed-in person to the right gate or form", () => {
    expect(gateLink(invite, "inan")).toEqual({
      kind: "signout",
      signedInAs: "inan",
      target: null,
      linkKind: "invite",
    });
    expect(gateLink({ kind: "reset", username: "alex" }, "inan")).toEqual({
      kind: "signout",
      signedInAs: "inan",
      target: "alex",
      linkKind: "reset",
    });
    expect(gateLink({ kind: "reset", username: "alex" }, "alex")).toEqual({
      kind: "reset",
      username: "alex",
    });
  });

  it("reads the token from the hash and builds the link from the page origin", () => {
    expect(tokenFromHash("#abc_123")).toBe("abc_123");
    expect(tokenFromHash("abc_123")).toBe("abc_123");
    expect(tokenFromHash("#")).toBe("");
    expect(linkAddress("https://tasks.example", "/link#tok")).toBe("https://tasks.example/link#tok");
    expect(linkAddress("http://localhost:4830/", "/link#tok")).toBe("http://localhost:4830/link#tok");
    expect(linkAddress("https://tasks.example", "link#tok")).toBe("https://tasks.example/link#tok");
    expect(linkAddress("https://tasks.example", "https://other.example/link#tok")).toBe(
      "https://other.example/link#tok",
    );
  });

  it("reads the retry time from a throttle answer", () => {
    expect(
      retryAfterSecondsFrom(new TaskboardApiError(429, "throttled", "Too many", { retryAfterSeconds: 12.2 })),
    ).toBe(13);
    expect(retryAfterSecondsFrom(new TaskboardApiError(429, "throttled", "Too many"))).toBe(60);
  });
});

describe("link hash changes", () => {
  it("starts again with a new token and ignores the old token's late answer", () => {
    const first = initialLinkRequest("old-token");
    expect(first).toEqual({ token: "old-token", generation: 0 });

    const next = nextLinkRequest(first, "#new-token");
    expect(next).toEqual({ token: "new-token", generation: 1 });
    expect(nextLinkRequest(first, "#old-token")).toBeNull();
    expect(nextLinkRequest(first, "")).toBeNull();
    expect(nextLinkRequest(first, "#")).toBeNull();

    expect(linkAnswerIsCurrent(first.generation, next?.generation ?? -1)).toBe(false);
    expect(linkAnswerIsCurrent(next?.generation ?? -1, next?.generation ?? -1)).toBe(true);
  });
});
