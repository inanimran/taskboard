import type { DefaultStage } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import {
  applyNames,
  builtInStages,
  confirmNames,
  followStages,
  freshList,
  isBuiltIn,
  moveRow,
  nameToSave,
  recolorRow,
  removeRow,
  restoreBeforeReset,
  restoreStage,
  type StageList,
  setText,
  stagesOf,
  textsOf,
  withTexts,
} from "./defaultStages";

const stage = (name: string, color: string | null = null): DefaultStage => ({ name, color });
const names = (stages: DefaultStage[]) => stages.map((item) => item.name);
const abc = [stage("A"), stage("B", "#3b82d6"), stage("C")];

let made = 0;
const makeId = () => {
  made += 1;
  return `new-${made}`;
};
/** A list whose rows have their first names as ids. */
const listOf = (stages: DefaultStage[]) => {
  const ids = names(stages);
  return freshList(stages, () => ids.shift() ?? makeId());
};
const start = listOf(abc);
const follow = (list: StageList, stages: DefaultStage[]) => followStages(list, stages, makeId);
const ids = (list: StageList) => list.rows.map((row) => row.id);
const drafts = (list: StageList) => list.rows.map((row) => row.draft);
const newNames = (list: StageList) => list.newNames.map((name) => name.text);
const withNew = (list: StageList, text: string): StageList => ({
  ...list,
  newNames: [...list.newNames, { id: "N", text, failed: false }],
});

describe("changing the list", () => {
  it("moves a stage and ignores moves past the ends", () => {
    expect(ids(moveRow(start, "A", 2) ?? start)).toEqual(["B", "C", "A"]);
    expect(moveRow(start, "B", 1)).toBeNull();
    expect(moveRow(start, "A", -1)).toBeNull();
    expect(moveRow(start, "C", 3)).toBeNull();
  });

  it("recolors one stage and removes any but the last", () => {
    expect(stagesOf(recolorRow(start, "B", null))[1]).toEqual(stage("B"));
    expect(ids(removeRow(start, "B") ?? start)).toEqual(["A", "C"]);
    expect(removeRow(listOf([stage("A")]), "A")).toBeNull();
  });

  it("saves a trimmed name only when it changes something", () => {
    expect(nameToSave("  Review ", "Doing")).toBe("Review");
    expect(nameToSave("   ", "Doing")).toBeNull();
    expect(nameToSave(" Doing ", "Doing")).toBeNull();
    expect(nameToSave(null, "Doing")).toBeNull();
  });

  it("applies one typed name or all of them and leaves empty new fields open", () => {
    const typed = withNew(setText(setText(start, "A", " One "), "C", "  "), " Review ");
    expect(names(stagesOf(applyNames(typed, "A")))).toEqual(["One", "B", "C"]);
    expect(names(stagesOf(applyNames(typed, "N")))).toEqual(["A", "B", "C", "Review"]);
    const all = applyNames(typed);
    expect(names(stagesOf(all))).toEqual(["One", "B", "C", "Review"]);
    expect(newNames(all)).toEqual([]);
    expect(newNames(applyNames(withNew(start, " ")))).toEqual([" "]);
  });

  it("puts a removed stage back and keeps changes made since", () => {
    expect(names(restoreStage([stage("A"), stage("New")], stage("B"), 1))).toEqual(["A", "B", "New"]);
    expect(names(restoreStage([stage("A")], stage("C"), 5))).toEqual(["A", "C"]);
  });

  it("knows the built-in list by names, order and missing colors", () => {
    expect(isBuiltIn(builtInStages())).toBe(true);
    expect(isBuiltIn(builtInStages().with(1, stage("Doing", "#3b82d6")))).toBe(false);
    expect(isBuiltIn([...builtInStages()].reverse())).toBe(false);
    expect(isBuiltIn([...builtInStages(), stage("Review")])).toBe(false);
  });

  it("undoes a reset and keeps stages added since", () => {
    expect(restoreBeforeReset(builtInStages(), abc)).toEqual(abc);
    const since = restoreBeforeReset([...builtInStages(), stage("New")], abc);
    expect(names(since)).toEqual(["A", "B", "C", "New"]);
  });
});

describe("following the saved list", () => {
  it("keeps ids through a move, a rename and a remove", () => {
    expect(ids(follow(start, [stage("C"), stage("A"), stage("B", "#3b82d6")]))).toEqual(["C", "A", "B"]);
    expect(ids(follow(start, abc.with(1, stage("Doing"))))).toEqual(["A", "B", "C"]);
    expect(ids(follow(start, [stage("A"), stage("C")]))).toEqual(["A", "C"]);
    expect(follow(start, [...abc])).toBe(start);
  });

  it("gives an added stage a new id and never uses one twice", () => {
    const added = ids(follow(start, [...abc, stage("A")]));
    expect(added.slice(0, 3)).toEqual(["A", "B", "C"]);
    expect(new Set(added).size).toBe(4);
  });

  it("keeps typed text with a stage that is renamed or moved elsewhere", () => {
    const typed = setText(start, "B", "Mine");
    expect(drafts(follow(typed, abc.with(1, stage("Theirs", "#3b82d6"))))).toEqual([null, "Mine", null]);
    expect(drafts(follow(typed, [stage("B", "#9159d0"), stage("A"), stage("C")]))).toEqual([
      "Mine",
      null,
      null,
    ]);
  });

  it("turns typed text into a new stage's name when its stage is removed elsewhere", () => {
    const list = follow(setText(start, "B", "Mine"), [stage("A"), stage("C")]);
    expect(drafts(list)).toEqual([null, null]);
    expect(newNames(list)).toEqual(["Mine"]);
  });

  it("makes names unsaved again when a save is taken back, but not confirmed ones", () => {
    const typed = withNew(setText(start, "B", "Mine"), "Review");
    const sent = moveRow(applyNames(typed), "B", 0) ?? start;
    const back = follow(sent, abc);
    expect(drafts(back)).toEqual([null, "Mine", null]);
    expect(newNames(back)).toEqual(["Review"]);
    expect(textsOf(follow(confirmNames(sent, sent), abc))).toEqual([]);
  });
});

describe("a name that could not be saved", () => {
  it("stops counting as failed when it is typed again, until the next save fails", () => {
    const refused = follow(applyNames(withNew(setText(start, "B", "Mine"), "Review")), abc);
    expect([refused.rows[1]?.failed, refused.newNames[0]?.failed]).toEqual([true, true]);
    const typed = setText(setText(refused, "B", "Mine 2"), "N", "Review 2");
    expect([typed.rows[1]?.failed, typed.newNames[0]?.failed]).toEqual([false, false]);
    const again = follow(applyNames(typed), abc);
    expect([again.rows[1]?.failed, again.newNames[0]?.failed]).toEqual([true, true]);
  });
});

describe("unsaved names kept in the browser", () => {
  const reopen = (list: StageList, stages: DefaultStage[]) => withTexts(listOf(stages), textsOf(list));

  it("come back to their own stage, also when two have the same name", () => {
    const twins = freshList([stage("A"), stage("A")], makeId);
    const list = withNew(setText(twins, twins.rows[1]?.id ?? "", "Mine"), "Review");
    const back = reopen(list, stagesOf(twins));
    expect(drafts(back)).toEqual([null, "Mine"]);
    expect(newNames(back)).toEqual(["Review"]);
  });

  it("stay visible when their stage is gone", () => {
    expect(newNames(reopen(setText(start, "B", "Mine"), [stage("A")]))).toEqual(["Mine"]);
  });

  it("are dropped when the server got them after all", () => {
    const sent = applyNames(withNew(setText(start, "B", "Mine"), "Review"));
    expect(textsOf(sent).map(({ text }) => text)).toEqual(["Mine", "Review"]);
    expect(textsOf(reopen(sent, stagesOf(sent)))).toEqual([]);
    expect(textsOf(reopen(sent, abc)).map(({ text }) => text)).toEqual(["Mine", "Review"]);
  });
});
