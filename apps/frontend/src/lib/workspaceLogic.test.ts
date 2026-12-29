import { describe, expect, it } from "vitest";
import { workspaceOf } from "../testing";
import {
  filterWorkspaces,
  roleBadges,
  sameNamed,
  sortWorkspaces,
  tabTitle,
  workspaceInitials,
} from "./workspaceLogic";

it("makes initials from the first two words, or two letters of a single one", () => {
  expect(workspaceInitials("Northstar Labs")).toBe("NL");
  expect(workspaceInitials("Müller & Co")).toBe("MC");
  expect(workspaceInitials("Personal")).toBe("PE");
  expect(workspaceInitials("client-alpha_two")).toBe("CA");
  expect(workspaceInitials("élan")).toBe("ÉL");
  expect(workspaceInitials("X")).toBe("X");
  expect(workspaceInitials("🚀")).toBe("");
});

describe("a list of workspaces", () => {
  const list = [
    workspaceOf("3", { name: "Zoo", slug: "zoo" }),
    workspaceOf("2", { name: "Work", slug: "work-2" }),
    workspaceOf("1", { name: "work", slug: "acme" }),
  ];

  it("is sorted by name, then address, and searched by both", () => {
    expect(
      sortWorkspaces(list)
        .map(({ id }) => id)
        .at(-1),
    ).toBe("3");
    expect(filterWorkspaces(list, " ACME ").map(({ id }) => id)).toEqual(["1"]);
    expect(filterWorkspaces(list, "")).toHaveLength(3);
  });

  it("knows which share a name", () => {
    expect([...sameNamed(list)].sort()).toEqual(["1", "2"]);
  });
});

it("names the workspace in the tab only for somebody in several", () => {
  const base = { page: "Home", workspace: "Work", appName: "taskboard" };
  expect(tabTitle({ ...base, several: false })).toBe("Home · taskboard");
  expect(tabTitle({ ...base, several: true })).toBe("Home · Work");
  expect(tabTitle({ ...base, task: "WEB-1 Fix", several: false })).toBe("WEB-1 Fix");
  expect(tabTitle({ ...base, task: "WEB-1 Fix", several: true })).toBe("WEB-1 Fix · Work");
});

describe("role badges", () => {
  const at = (
    serverRole: "owner" | "admin" | "member",
    workspaceRole: "owner" | "admin" | "member" | null,
    several = false,
  ) => roleBadges({ serverRole, workspaceRole, workspaceName: workspaceRole && "Work", several });

  it("are one word while the two roles say the same or there is none on the server", () => {
    expect(at("owner", "owner")).toEqual(["Owner"]);
    expect(at("member", "admin")).toEqual(["Admin"]);
    expect(at("member", "owner", true)).toEqual(["Owner"]);
  });

  it("say which role is which as soon as they could be mixed up", () => {
    expect(at("admin", "member")).toEqual(["Member in Work", "Server admin"]);
    expect(at("owner", "owner", true)).toEqual(["Owner in Work", "Server owner"]);
    expect(at("admin", null)).toEqual(["Server admin"]);
    expect(at("member", null)).toEqual([]);
  });
});
