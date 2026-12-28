import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoardListResult, BoardStage, Label } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { resolveConnection, writeConfig } from "./config";
import { CliError } from "./errors";
import { pickBoard, pickLabel, pickStage } from "./resolve";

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
