import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeStorage, workspaceOf } from "../testing";
import { resolvePlace, safeNext, startWorkspace, underNewAddress } from "./places";

const archivedAt = "2026-02-01T00:00:00.000Z";
const work = workspaceOf("w1", { slug: "work" });
const home = workspaceOf("w2", { slug: "home" });

describe("the workspace an address means", () => {
  it("is one of the person's own, whatever the case it is written in", () => {
    expect(resolvePlace([work, home], "home", null)).toEqual({ kind: "open", workspace: home });
    expect(resolvePlace([work, home], "WORK", home)).toEqual({ kind: "open", workspace: work });
  });

  it("looks the same for one that does not exist and one they are not in", () => {
    expect(resolvePlace([work], "home", null)).toEqual({ kind: "unknown" });
    expect(resolvePlace([work], "nowhere", null)).toEqual({ kind: "unknown" });
  });

  it("tells a member that it is archived", () => {
    const archived = { ...work, archivedAt };
    expect(resolvePlace([archived, home], "work", null)).toEqual({ kind: "archived", workspace: archived });
    // Another one was on screen, so nothing typed is at stake here.
    expect(resolvePlace([archived, home], "work", home).kind).toBe("archived");
  });

  it("notices losing the one on screen, with the reason", () => {
    expect(resolvePlace([home], "work", work)).toEqual({ kind: "lost", workspace: work, reason: "removed" });
    const archived = { ...work, archivedAt };
    expect(resolvePlace([archived], "work", work)).toEqual({
      kind: "lost",
      workspace: archived,
      reason: "archived",
    });
  });

  it("follows the one on screen to a new address, also when another one takes the old", () => {
    const moved = { ...work, slug: "office" };
    expect(resolvePlace([moved, home], "work", work)).toEqual({ kind: "moved", workspace: moved });
    const taker = { ...home, slug: "work" };
    expect(resolvePlace([moved, taker], "work", work)).toEqual({ kind: "moved", workspace: moved });
    expect(underNewAddress("/work/boards/b1?task=WEB-1", "office")).toBe("/office/boards/b1?task=WEB-1");
    expect(underNewAddress("/work?task=WEB-1", "office")).toBe("/office?task=WEB-1");
  });
});

describe("an old link", () => {
  const moved = workspaceOf("w1", { slug: "office", formerSlugs: ["team", "work"] });

  it("leads its members to the new address, and anybody else nowhere", () => {
    expect(resolvePlace([home, moved], "Work", null)).toEqual({ kind: "moved", workspace: moved });
    expect(resolvePlace([home, moved], "team", home)).toEqual({ kind: "moved", workspace: moved });
    expect(resolvePlace([home], "work", null)).toEqual({ kind: "unknown" });
  });

  it("says so when the workspace is archived", () => {
    const archived = { ...moved, archivedAt };
    expect(resolvePlace([archived], "work", null)).toEqual({ kind: "archived", workspace: archived });
  });
});

describe("where to start", () => {
  it("is the workspace used last, else the first one that is not archived", () => {
    expect(startWorkspace([work, home], "w2")).toBe(home);
    expect(startWorkspace([work, home], "gone")).toBe(work);
    expect(startWorkspace([{ ...work, archivedAt }, home], "w1")).toBe(home);
    expect(startWorkspace([{ ...work, archivedAt }], "w1")).toBeNull();
  });

  it("goes on after signing in to a page of the app only", () => {
    expect(safeNext("/work/boards/WEB?task=WEB-12")).toBe("/work/boards/WEB?task=WEB-12");
    expect(safeNext("/work?q=a//b%2Fc#top")).toBe("/work?q=a//b%2Fc#top");
    expect(safeNext("/work/./boards/../calendar")).toBe("/work/calendar");
    for (const next of [
      undefined,
      "/",
      "//evil.example",
      "/\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "/login?next=/work",
      "/link",
      "/api/v1/auth/me",
      // One slash at first, but not once a browser has read it.
      "/..//evil.example",
      "/.//evil.example",
      "/work/..//evil.example",
      "/work/../..//evil.example",
      "/%2e%2e//evil.example",
      "/.%2E//evil.example",
      "/%2F/evil.example",
      "/%2fevil.example",
      "/%252fevil.example",
      "/%5Cevil.example",
      "/work/../\\evil.example",
      "/work\\..\\evil",
      "/\t/evil.example",
      "/\n//evil.example",
      "/ /evil.example",
      " //evil.example",
      "/work\u0000",
      "/%09/evil.example",
      "/work//boards",
      "/work/%E0%A4%A",
      "/work/../login",
      "/%6cogin",
      "/LINK",
      "/./",
      "work",
    ]) {
      expect(safeNext(next), JSON.stringify(next)).toBeNull();
    }
  });
});

describe("the workspace used last", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is kept per person, and not for the next one in this browser", async () => {
    vi.stubGlobal("localStorage", new FakeStorage());
    vi.resetModules();
    const { rememberWorkspace, readLastWorkspace } = await import("./places");
    const { hearMe, meOf } = await import("../testing");
    const { signOutLocally } = await import("../api/client");
    hearMe(meOf("alex"));
    rememberWorkspace("alex", "northstar-labs");
    expect(readLastWorkspace("blair")).toBeNull();
    // An expired session is still the same person's.
    signOutLocally();
    expect(readLastWorkspace("alex")).toBe("northstar-labs");

    rememberWorkspace("blair", "garden-club");
    hearMe(meOf("blair"));
    expect(JSON.stringify(localStorage)).not.toContain("northstar");
    expect(readLastWorkspace("blair")).toBe("garden-club");
    signOutLocally(true);
    expect(JSON.stringify(localStorage)).not.toContain("garden");
  });
});
