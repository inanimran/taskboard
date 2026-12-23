import { describe, expect, it } from "vitest";
import {
  type DraftState,
  isDirty,
  isUnsaved,
  keepMine,
  leave,
  moveCaret,
  openDraft,
  revert,
  saveDone,
  saveFailed,
  savesOnOpen,
  serverChanged,
  startSave,
  takeTheirs,
  titleUndoFrom,
  typed,
} from "./draftState";

const open = (server: string) => openDraft(server, null);
const saving = (s: DraftState) => {
  const started = startSave(s);
  if (!started) throw new Error("nothing to save");
  return started;
};

describe("text the user has not changed", () => {
  it("follows the server and is never saved", () => {
    const s = serverChanged(open("old"), "old\nagent");
    expect(s).toMatchObject({ text: "old\nagent", theirs: null });
    expect(startSave(s)).toBeNull();
  });

  it("counts as unchanged again after a save or after typing it back", () => {
    const saved = saveDone(saving(typed(open("a"), "ab ")), "ab");
    expect(isDirty(saved)).toBe(false);
    expect(serverChanged(saved, "ab agent").text).toBe("ab agent");
    expect(startSave(typed(typed(open("a"), "ab"), "a"))).toBeNull();
  });

  it("takes the server's exact value only when the field is left", () => {
    const saved = saveDone(saving(typed(open("a"), "ab\n")), "ab");
    expect(saved.text).toBe("ab\n");
    expect(leave(saved).text).toBe("ab");
  });
});

describe("text changed on both sides", () => {
  const conflict = serverChanged(typed(open("old"), "mine"), "theirs");

  it("keeps both and saves neither until the user picks", () => {
    expect(conflict).toMatchObject({ text: "mine", theirs: "theirs" });
    expect(startSave(conflict)).toBeNull();
    expect(startSave(typed(conflict, "mine too"))).toBeNull();
    expect(revert(conflict)).toBe(conflict);
    expect(leave(conflict)).toBe(conflict);
  });

  it("saves mine over the value the user saw, or takes theirs", () => {
    expect(saving(keepMine(conflict))).toMatchObject({ sending: "mine", base: "theirs" });
    expect(takeTheirs(conflict)).toMatchObject({ text: "theirs", base: "theirs", theirs: null });
  });

  it("is over when both sides end up the same or the other change is undone", () => {
    expect(serverChanged(conflict, "mine")).toMatchObject({ text: "mine", base: "mine", theirs: null });
    expect(serverChanged(conflict, "old")).toMatchObject({ text: "mine", base: "old", theirs: null });
  });

  it("starts when the server refuses a save", () => {
    const refused = saveFailed(saving(typed(open("old"), "mine")), "theirs");
    expect(refused).toMatchObject({ text: "mine", theirs: "theirs", sending: null });
    // An earlier try did arrive and only its answer was lost.
    expect(isDirty(saveFailed(saving(typed(open("old"), "mine")), "mine"))).toBe(false);
  });
});

describe("a save in flight", () => {
  const sent = saving(typed(open("old"), "mine"));

  it("keeps the text when it fails and the caches roll back", () => {
    const failed = serverChanged(saveFailed(serverChanged(sent, "mine")), "old");
    expect(failed).toMatchObject({ text: "mine", base: "old", theirs: null });
    expect(isUnsaved(failed)).toBe(true);
    expect(saving(typed(failed, "mine, more")).sending).toBe("mine, more");
  });

  it("keeps what was typed meanwhile as the next change", () => {
    const done = saveDone(typed(sent, "mine, more"), "mine");
    expect(saving(done)).toMatchObject({ sending: "mine, more", base: "mine" });
  });

  it("takes a newer value that arrived before its answer", () => {
    const seen = serverChanged(sent, "mine\nagent");
    expect(saveDone(seen, "mine")).toMatchObject({ text: "mine\nagent", theirs: null });
    expect(saveDone(typed(seen, "mine, more"), "mine")).toMatchObject({
      text: "mine, more",
      theirs: "mine\nagent",
    });
  });

  it("notices a change that arrived before it failed", () => {
    expect(saveFailed(serverChanged(sent, "theirs"))).toMatchObject({ text: "mine", theirs: "theirs" });
  });
});

describe("opening with a stored draft", () => {
  it("resumes it when the server value is still the one it started from", () => {
    const s = openDraft("old", { value: "mine", base: "old" });
    expect(s).toMatchObject({ text: "mine", theirs: null });
    expect(savesOnOpen(s)).toBe(true);
  });

  it("asks when the server value has moved or the start is unknown", () => {
    const moved = openDraft("new", { value: "mine", base: "old" });
    expect(moved).toMatchObject({ text: "mine", theirs: "new" });
    expect(savesOnOpen(moved)).toBe(false);
    expect(savesOnOpen(openDraft("new", { value: "mine", base: null }))).toBe(false);
    expect(savesOnOpen(openDraft("old", null))).toBe(false);
  });

  it("keeps asking about a draft of unknown start, whatever the server does, until the user picks", () => {
    const s = openDraft("new", { value: "mine", base: null });
    expect(s).toMatchObject({ text: "mine", base: null, theirs: "new" });
    const back = serverChanged(serverChanged(typed(s, "mine too"), "newer"), "new");
    expect(back).toMatchObject({ text: "mine too", base: null, theirs: "new" });
    expect(startSave(leave(back))).toBeNull();
    expect(saving(keepMine(back))).toMatchObject({ sending: "mine too", base: "new" });
    expect(isDirty(openDraft("mine", { value: "mine", base: null }))).toBe(false);
  });

  it("stays unsaved when the cache may only hold the prediction of a lost save", () => {
    const s = openDraft("mine", { value: "mine", base: "old" });
    expect(isDirty(s)).toBe(true);
    expect(serverChanged(s, "old")).toMatchObject({ text: "mine", theirs: null });
  });
});

it("moveCaret keeps the caret next to the same text", () => {
  expect(moveCaret("abc", "abc\nagent", 3)).toBe(3);
  expect(moveCaret("abc", "new\nabc", 1)).toBe(5);
  expect(moveCaret("one two three", "one 2 three", 13)).toBe(11);
  expect(moveCaret("one two three", "one 2 three", 6)).toBe(5);
});

it("takes a save that arrived as the new start when its answer was lost or the page closed first", () => {
  const closed = openDraft("mine", { value: "mine more", base: "old", sent: "mine" });
  expect(closed).toMatchObject({ text: "mine more", base: "mine", theirs: null, sent: null });
  expect(isDirty(closed)).toBe(true);

  const failed = saveFailed(saving(typed(open("old"), "mine")), null);
  expect(failed).toMatchObject({ text: "mine", base: "old", sending: null, sent: "mine" });
  const arrived = serverChanged(failed, "mine");
  expect(arrived).toMatchObject({ text: "mine", base: "mine", theirs: null, sent: null });
  expect(isDirty(arrived)).toBe(false);
});

it("keeps a title undo from the last saved text back to the focus start", () => {
  expect(titleUndoFrom("old", null)).toBeNull();
  expect(titleUndoFrom("old", "old ")).toBeNull();
  expect(titleUndoFrom("old", "new")).toBe("new");
  // A failed later save leaves the earlier saved text as the undo's start.
  let saved = titleUndoFrom("old", "first");
  expect(titleUndoFrom("old", saved)).toBe("first");
  saved = titleUndoFrom("old", "second");
  expect(titleUndoFrom("old", saved)).toBe("second");
  expect(titleUndoFrom("old", "old")).toBeNull();
});
