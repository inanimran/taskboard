import type { UserRole } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import {
  canOpenSection,
  sectionAt,
  sectionPath,
  settingsSections,
  showsMemberArchivedLink,
} from "./settingsSections";

const roles = (server: UserRole | null, workspace: UserRole | null) => ({ server, workspace });

describe("settings sections", () => {
  it("shows the workspace group by the role there and the server group by the one on the server", () => {
    const personal = ["account", "preferences", "keys"];
    const workspace = ["general", "members"];
    const server = ["server-accounts", "server-workspaces"];
    expect(settingsSections(roles("owner", "owner"))).toEqual({ personal, workspace, server });
    expect(settingsSections(roles("member", "admin"))).toEqual({ personal, workspace, server: [] });
    expect(settingsSections(roles("admin", "member"))).toEqual({ personal, workspace: [], server });
    expect(settingsSections(roles("member", "member"))).toEqual({ personal, workspace: [], server: [] });
  });

  it("leaves out what belongs to a workspace for somebody who is in none", () => {
    expect(settingsSections(roles("owner", null))).toEqual({
      personal: ["account", "preferences"],
      workspace: [],
      server: ["server-accounts", "server-workspaces"],
    });
    expect(canOpenSection("keys", roles("owner", null))).toBe(false);
    expect(canOpenSection("archived", roles("owner", null))).toBe(false);
  });

  it("refuses the address of a section somebody has no right to", () => {
    expect(canOpenSection("members", roles("owner", "member"))).toBe(false);
    expect(canOpenSection("server-accounts", roles("member", "owner"))).toBe(false);
    expect(canOpenSection("account", roles("member", "member"))).toBe(true);
  });

  it("finds every section again by its address, in a workspace and outside", () => {
    for (const slug of ["acme", null]) {
      for (const section of ["account", "preferences", "server-accounts", "server-workspaces"] as const) {
        expect(sectionAt(sectionPath(section, slug), slug)).toBe(section);
      }
    }
    expect(sectionPath("server-accounts", "acme")).toBe("/acme/settings/server/accounts");
    expect(sectionPath("server-accounts", null)).toBe("/settings/accounts");
    expect(sectionAt("/acme/settings/nothing", "acme")).toBeNull();
  });

  it("shows the quiet archived link to members only, and only when archived boards exist", () => {
    expect(showsMemberArchivedLink("member", 0)).toBe(false);
    expect(showsMemberArchivedLink("member", 1)).toBe(true);
    expect(showsMemberArchivedLink("owner", 2)).toBe(false);
    expect(showsMemberArchivedLink(null, 2)).toBe(false);
  });
});
