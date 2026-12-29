import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardListResult, BoardStage, Label } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { resolveConnection, writeConfig } from "./config";
import { CliError } from "./errors";
import { pickBoard, pickLabel, pickStage, type Resolver, resolveAssignee } from "./resolve";

const boards: BoardListResult = [
  {
    id: "b1",
    name: "Personal",
    description: null,
    key: "PER",
    nextTaskNumber: 3,
    starred: true,
    isDefault: true,
    position: 0,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    deletedByUserId: null,
    deleteBatchId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    stageCount: 2,
    openCount: 2,
    overdueCount: 0,
  },
  {
    id: "b2",
    name: "Website",
    description: null,
    key: "WEB",
    nextTaskNumber: 1,
    starred: false,
    isDefault: false,
    position: 1,
    archivedAt: null,
    deletedAt: null,
    deletedBy: null,
    deletedByUserId: null,
    deleteBatchId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    stageCount: 2,
    openCount: 0,
    overdueCount: 0,
  },
];

const stages: BoardStage[] = [
  {
    id: "s1",
    boardId: "b1",
    name: "Backlog",
    color: null,
    position: 0,
    deletedAt: null,
    deletedBy: null,
    deletedByUserId: null,
    deleteBatchId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "s2",
    boardId: "b1",
    name: "Doing",
    color: null,
    position: 1,
    deletedAt: null,
    deletedBy: null,
    deletedByUserId: null,
    deleteBatchId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

const labels: Label[] = [
  {
    id: "l1",
    boardId: "b1",
    name: "Bug",
    color: null,
    position: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

describe("name resolution", () => {
  it("matches board keys case-insensitively", () => {
    expect(pickBoard(boards, "web").key).toBe("WEB");
  });

  it("lists the valid names on an unknown board, stage or label", () => {
    expect(() => pickBoard(boards, "nope")).toThrowError(CliError);
    expect(() => pickBoard(boards, "nope")).toThrowError(
      /Unknown board "nope".*PER \(Personal\).*WEB \(Website\)/,
    );
    expect(() => pickStage(stages, "review", "board PER")).toThrowError(
      /Unknown stage "review" on board PER\. Valid stages: Backlog, Doing/,
    );
    expect(() => pickLabel(labels, "urgent", "board PER")).toThrowError(
      /Unknown label "urgent" on board PER\. Valid labels: Bug/,
    );
  });
});

describe("assignee resolution", () => {
  const users = [
    { id: "u1", username: "alice", disabled: false },
    { id: "u2", username: "bob", disabled: true },
  ];
  const resolver = {
    boards: async () => boards,
    stages: async () => stages,
    labels: async () => labels,
    users: async () => users,
    me: async () => ({ user: null, token: { id: "t1", name: "agent", prefix: "tb_x", userId: "u0" } }),
  } as Resolver;

  it("resolves usernames, @names, ids, me, none and unassigned", async () => {
    expect(await resolveAssignee(resolver, "alice")).toBe("u1");
    expect(await resolveAssignee(resolver, "@Alice")).toBe("u1");
    expect(await resolveAssignee(resolver, "u1")).toBe("u1");
    expect(await resolveAssignee(resolver, "me")).toBe("u0");
    expect(await resolveAssignee(resolver, "owner")).toBe("u0");
    expect(await resolveAssignee(resolver, "none", { allowNone: true })).toBeNull();
    expect(await resolveAssignee(resolver, "unassigned", { allowUnassigned: true })).toBe("unassigned");
  });

  it("lists active people for unknown or turned-off names", async () => {
    await expect(resolveAssignee(resolver, "nobody")).rejects.toThrow(/Unknown person "nobody".*alice/);
    await expect(resolveAssignee(resolver, "bob")).rejects.toThrow(/turned off.*alice/);
    expect(await resolveAssignee(resolver, "bob", { allowDisabled: true })).toBe("u2");
  });

  it("uses a session user as me when available", async () => {
    const session = {
      ...resolver,
      me: async () => ({
        user: { id: "u9", username: "alice", email: "a@example.com" },
        token: null,
      }),
    } as unknown as Resolver;
    expect(await resolveAssignee(session, "me")).toBe("u9");
  });
});

describe("resolveConnection token scoping", () => {
  it("never sends a stored token to a different origin", () => {
    const dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
    const oldXdg = process.env.XDG_CONFIG_HOME;
    const oldUrl = process.env.TASKBOARD_URL;
    const oldToken = process.env.TASKBOARD_TOKEN;
    try {
      process.env.XDG_CONFIG_HOME = dir;
      delete process.env.TASKBOARD_URL;
      delete process.env.TASKBOARD_TOKEN;
      writeConfig({ url: "http://one.example:4820", token: "stored-token" });

      expect(resolveConnection()).toEqual({
        url: "http://one.example:4820",
        token: "stored-token",
      });
      expect(resolveConnection({ url: "http://one.example:4820/" })).toEqual({
        url: "http://one.example:4820",
        token: "stored-token",
      });
      expect(() => resolveConnection({ url: "http://two.example:4820" })).toThrowError(CliError);
      expect(resolveConnection({ url: "http://two.example:4820", token: "flag-token" })).toEqual({
        url: "http://two.example:4820",
        token: "flag-token",
      });

      process.env.TASKBOARD_URL = "http://two.example:4820";
      expect(() => resolveConnection()).toThrowError(CliError);
      process.env.TASKBOARD_TOKEN = "env-token";
      expect(resolveConnection()).toEqual({
        url: "http://two.example:4820",
        token: "env-token",
      });
    } finally {
      if (oldXdg === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = oldXdg;
      if (oldUrl === undefined) delete process.env.TASKBOARD_URL;
      else process.env.TASKBOARD_URL = oldUrl;
      if (oldToken === undefined) delete process.env.TASKBOARD_TOKEN;
      else process.env.TASKBOARD_TOKEN = oldToken;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
