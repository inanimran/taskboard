import { describe, expect, it } from "vitest";
import {
  claimStageAttempt,
  releaseStageAttempt,
  replaceStageAttempt,
  restoreStageName,
  shouldRestoreStageName,
  stageFailureTitle,
  stageKeysForBoard,
} from "./addStageLogic";

describe("restoring a failed stage name", () => {
  it("puts the old name back only while the field is empty", () => {
    expect(restoreStageName("", "A")).toEqual({ next: "A", restored: true });
    expect(restoreStageName("B", "A")).toEqual({ next: "B", restored: false });
    expect(restoreStageName(" ", "A")).toEqual({ next: " ", restored: false });
  });

  it("names the lost stage in the title only when it wasn't put back", () => {
    expect(stageFailureTitle("A", true)).toBe("Could not add the stage");
    expect(stageFailureTitle("A", false)).toBe('Could not add the stage "A"');
  });

  it("only puts it back when mounted, on the same board and into an empty field", () => {
    expect(shouldRestoreStageName(true, "b1", "b1", "")).toBe(true);
    expect(shouldRestoreStageName(false, "b1", "b1", "")).toBe(false);
    expect(shouldRestoreStageName(true, "b1", "b2", "")).toBe(false);
    expect(shouldRestoreStageName(true, "b1", "b1", "B")).toBe(false);
  });
});

describe("stage retry keys", () => {
  it("keeps a key per name and replaces or removes only that attempt", () => {
    let next = 0;
    const makeKey = () => `key-${++next}`;
    const keys = new Map<string, string>();
    const first = claimStageAttempt(keys, "A", makeKey);
    expect(first).toEqual({ action: "A", key: "key-1" });
    expect(claimStageAttempt(keys, "A", makeKey)).toEqual(first);
    const second = claimStageAttempt(keys, "B", makeKey);
    expect(second).toEqual({ action: "B", key: "key-2" });

    replaceStageAttempt(keys, "A", "key-1", "key-new");
    expect(keys.get("A")).toBe("key-new");
    expect(keys.get("B")).toBe("key-2");
    replaceStageAttempt(keys, "B", "stale", "key-stale");
    expect(keys.get("B")).toBe("key-2");

    releaseStageAttempt(keys, "A", "key-1");
    expect(keys.get("A")).toBe("key-new");
    releaseStageAttempt(keys, "A", "key-new");
    expect(keys.has("A")).toBe(false);
    expect(keys.get("B")).toBe("key-2");
    expect(claimStageAttempt(keys, "A", makeKey).key).toBe("key-3");
  });

  it("keeps board retry keys separate", () => {
    const boards = new Map<string, Map<string, string>>();
    const first = claimStageAttempt(stageKeysForBoard(boards, "b1"), "A", () => "b1-key");
    const second = claimStageAttempt(stageKeysForBoard(boards, "b2"), "A", () => "b2-key");
    expect(first.key).toBe("b1-key");
    expect(second.key).toBe("b2-key");
    expect(stageKeysForBoard(boards, "b1").get("A")).toBe("b1-key");
    expect(stageKeysForBoard(boards, "b2").get("A")).toBe("b2-key");
  });
});
