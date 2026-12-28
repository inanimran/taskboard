import { describe, expect, it } from "vitest";
import {
  canPickAdminRole,
  canViewSharedSettings,
  settingsSections,
  showsAdminScope,
  showsMemberArchivedLink,
} from "./settingsSections";

describe("settings sections by role", () => {
  it("gives everyone the three personal screens and only owners and admins the shared ones", () => {
    const personal = ["account", "preferences", "keys"];
    expect(settingsSections("owner")).toEqual({ personal, shared: ["general", "people"] });
    expect(settingsSections("admin")).toEqual({ personal, shared: ["general", "people"] });
    expect(settingsSections("member")).toEqual({ personal, shared: [] });
    expect(settingsSections(null)).toEqual({ personal, shared: [] });
  });

  it("tells who can view shared settings and who sees the admin-only notices", () => {
    expect(canViewSharedSettings("owner")).toBe(true);
    expect(canViewSharedSettings("admin")).toBe(true);
    expect(canViewSharedSettings("member")).toBe(false);

    expect(canPickAdminRole("owner")).toBe(true);
    expect(canPickAdminRole("admin")).toBe(false);
    expect(canPickAdminRole("member")).toBe(false);

    expect(showsAdminScope("owner")).toBe(false);
    expect(showsAdminScope("admin")).toBe(true);
    expect(showsAdminScope("member")).toBe(false);
  });

  it("shows the quiet archived link to members only when archived boards exist", () => {
    expect(showsMemberArchivedLink("member", 0)).toBe(false);
    expect(showsMemberArchivedLink("member", 1)).toBe(true);
    expect(showsMemberArchivedLink("owner", 2)).toBe(false);
    expect(showsMemberArchivedLink("admin", 2)).toBe(false);
  });
});
