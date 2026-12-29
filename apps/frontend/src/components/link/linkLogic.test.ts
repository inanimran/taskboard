import { TaskboardApiError } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { meOf, workspaceOf } from "../../testing";
import {
  classifyLinkError,
  initialLinkRequest,
  initialLinkState,
  isInvalidLinkError,
  linkAddress,
  linkAnswerIsCurrent,
  linkView,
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

describe("what the link page shows", () => {
  const invite = {
    kind: "invite",
    workspaceId: "w2",
    workspaceName: "Work",
    archived: false,
    role: "member",
  } as const;
  const reset = { kind: "reset", username: "alex" } as const;
  const outsider = meOf("carol", [workspaceOf("w1")]);
  const work = workspaceOf("w2");

  it("says that a link does not work whoever is signed in", () => {
    for (const me of [null, outsider]) expect(linkView(null, me, null)).toEqual({ kind: "invalid" });
  });

  it("offers a new account to a visitor, and signing in to who has one", () => {
    expect(linkView(invite, null, null)).toEqual({ kind: "new", link: invite });
    expect(linkView(invite, null, "sign-in")).toEqual({ kind: "sign-in", link: invite });
  });

  it("joins with the account that is signed in, unless they want another one", () => {
    expect(linkView(invite, outsider, null)).toEqual({ kind: "join", link: invite });
    expect(linkView(invite, outsider, "other-account")).toEqual({ kind: "switch", link: invite });
  });

  it("tells a member that they are in it already, also right after they signed in here", () => {
    const member = meOf("carol", [workspaceOf("w1"), work]);
    expect(linkView(invite, member, null)).toEqual({ kind: "member", workspace: work });
    expect(linkView(invite, member, "sign-in")).toEqual({ kind: "member", workspace: work });
    expect(linkView(invite, member, "other-account").kind).toBe("switch");
  });

  it("explains an archived workspace before anything else about it", () => {
    const archived = { ...invite, archived: true };
    const member = meOf("carol", [{ ...work, archivedAt: "2026-02-01T00:00:00.000Z" }]);
    for (const me of [null, outsider, member]) {
      expect(linkView(archived, me, null)).toEqual({ kind: "archived", workspaceName: "Work" });
    }
  });

  it("lets only the person it is for use a password link while somebody is signed in", () => {
    expect(linkView(reset, null, null)).toEqual({ kind: "reset", username: "alex" });
    expect(linkView(reset, meOf("alex"), null)).toEqual({ kind: "reset", username: "alex" });
    expect(linkView(reset, outsider, null)).toEqual({ kind: "wrong-person", username: "alex" });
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
