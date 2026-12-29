import { describe, expect, it } from "vitest";
import {
  accountEventPlan,
  boardEventChangesDefault,
  boardEventPlan,
  settingEventPlan,
  taskAttentionQueryKeys,
  userEventQueryKeys,
} from "./eventEffects";
import { queryKeys } from "./keys";

describe("account event refreshes", () => {
  it("refreshes only the people, links and keys here for a user event, and lists of accounts beside it", () => {
    const plan = accountEventPlan("user", false);
    expect(plan?.workspace).toEqual([queryKeys.users, queryKeys.invites, queryKeys.tokens]);
    expect(plan?.account).toEqual([queryKeys.accounts, queryKeys.resetLinks, queryKeys.serverWorkspaces]);
  });

  it("asks who is signed in again for one's own account and for every event about a workspace", () => {
    expect(accountEventPlan("user", true)?.account).toContain(queryKeys.auth);
    expect(accountEventPlan("workspace", false)).toEqual({
      workspace: [],
      account: [queryKeys.auth, queryKeys.serverWorkspaces],
    });
  });

  it("refreshes links and keys from their id-only events and leaves other events alone", () => {
    expect(accountEventPlan("user_link", false)).toEqual({
      workspace: [queryKeys.invites],
      account: [queryKeys.resetLinks],
    });
    expect(accountEventPlan("token", false)?.workspace).toEqual([queryKeys.tokens]);
    for (const entity of ["board", "task", "comment"]) expect(accountEventPlan(entity, true)).toBeNull();
  });
});

describe("setting and board event refreshes", () => {
  it("refreshes only settings for a time format change", () => {
    expect(settingEventPlan("personal", "timeFormat")).toEqual({ keys: [queryKeys.settings] });
  });

  it("refreshes only what depends on agentSeenAt", () => {
    const plan = settingEventPlan("agentSeenAt", "updated");
    expect(plan?.keys).toEqual([queryKeys.settings, queryKeys.agentChanges, queryKeys.activityUnseen]);
    expect(plan?.boardCards).toBe(true);
    expect(plan?.keys).not.toContainEqual(queryKeys.home());
    expect(plan?.keys).not.toContainEqual(queryKeys.calendar());
    expect(plan?.keys).not.toContainEqual(queryKeys.tasks());
    expect(plan?.keys).not.toContainEqual(queryKeys.trash());
    expect(plan?.keys).not.toContainEqual(queryKeys.activity());
    expect(plan?.keys).not.toContainEqual(queryKeys.boards());
    expect(plan?.keys).not.toContainEqual(queryKeys.users);
  });

  it("refreshes boards and settings for a default board change without task views, trash or activity", () => {
    const fromSettings = settingEventPlan("personal", "defaultBoard");
    expect(fromSettings).toEqual({
      keys: [queryKeys.settings, queryKeys.boards()],
      allBoardDetails: true,
    });
    const fromBoardMenu = boardEventPlan("b1", "default");
    expect(fromBoardMenu).toEqual({
      keys: [queryKeys.boards(), queryKeys.settings],
      allBoardDetails: true,
    });
    for (const plan of [fromSettings, fromBoardMenu]) {
      expect(plan?.keys).not.toContainEqual(queryKeys.home());
      expect(plan?.keys).not.toContainEqual(queryKeys.tasks());
      expect(plan?.keys).not.toContainEqual(queryKeys.calendar());
      expect(plan?.keys).not.toContainEqual(queryKeys.trash());
      expect(plan?.keys).not.toContainEqual(queryKeys.activity());
      expect(plan?.keys).not.toContainEqual(queryKeys.activityUnseen);
      expect(plan?.keys).not.toContainEqual(["board"]);
    }
  });

  it("refreshes only boards for a star change and never tasks, trash or activity", () => {
    for (const action of ["starred", "unstarred"]) {
      const plan = boardEventPlan("b1", action);
      expect(plan).toEqual({ keys: [queryKeys.boards()], boardDetailIds: ["b1"] });
      expect(plan?.keys).not.toContainEqual(queryKeys.settings);
      expect(plan?.keys).not.toContainEqual(queryKeys.home());
      expect(plan?.keys).not.toContainEqual(queryKeys.tasks());
      expect(plan?.keys).not.toContainEqual(queryKeys.trash());
      expect(plan?.keys).not.toContainEqual(queryKeys.activity());
    }
  });

  it("handles a personal time zone change without trash or activity", () => {
    const plan = settingEventPlan("personal", "updated");
    expect(plan?.keys).toEqual([
      queryKeys.settings,
      queryKeys.boards(),
      queryKeys.home(),
      queryKeys.calendar(),
      queryKeys.tasks(),
    ]);
    expect(plan?.boardCards).toBe(true);
    expect(plan?.keys).not.toContainEqual(queryKeys.trash());
    expect(plan?.keys).not.toContainEqual(queryKeys.activity());
    expect(plan?.keys).not.toContainEqual(queryKeys.activityUnseen);
    expect(plan?.keys).not.toContainEqual(queryKeys.agentChanges);
  });
});

describe("board lifecycle default refreshes", () => {
  it("refreshes settings when an active board set or order can change the effective default", () => {
    for (const action of ["created", "archived", "unarchived", "deleted", "restored", "reordered"]) {
      expect(boardEventChangesDefault(action)).toBe(true);
    }
    for (const action of ["updated", "starred", "unstarred"]) {
      expect(boardEventChangesDefault(action)).toBe(false);
    }
  });
});

describe("assignment live events", () => {
  it("refreshes task views when a user is updated, but not for other user events", () => {
    expect(userEventQueryKeys("created")).toBeNull();
    expect(userEventQueryKeys("updated")).toEqual([
      queryKeys.home(),
      queryKeys.tasks(),
      queryKeys.calendar(),
      queryKeys.activityUnseen,
      ["board"],
      ["task"],
    ]);
  });

  it("refreshes only Home and the unseen count for confirmed reminders and seen assignments", () => {
    for (const action of ["reminder_confirmed", "assignment_seen"]) {
      expect(taskAttentionQueryKeys(action)).toEqual([queryKeys.home(), queryKeys.activityUnseen]);
    }
    for (const action of ["updated", "created", "deleted", "completed", "reminder"]) {
      expect(taskAttentionQueryKeys(action)).toBeNull();
    }
  });
});
