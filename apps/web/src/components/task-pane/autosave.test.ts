import { TaskboardApiError } from "@taskboard/client";
import { beforeEach, expect, it, vi } from "vitest";
import { type AutosaveSession, openSession } from "./autosave";
import { readDraftRecord, writeDraftRecord } from "./drafts";

const KEY = "t1:notes";
let answers: Array<{ resolve: (saved: string) => void; reject: (error: unknown) => void }>;
const save = vi.fn((_next: string, _expected: string) => {
  return new Promise<string>((resolve, reject) => answers.push({ resolve, reject }));
});
const onFailed = vi.fn();

function field(
  server: string,
  options: { savesOnOpen?: boolean } = {},
): { session: AutosaveSession; close: () => void } {
  const session = openSession(KEY, server);
  session.handlers = {
    label: "notes",
    save,
    onFailed,
    currentValue: () => null,
    ...(options.savesOnOpen ? { savesOnOpen: true } : {}),
  };
  return { session, close: session.attach() };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  answers = [];
  vi.clearAllMocks();
  return () => vi.unstubAllGlobals();
});

it("keeps the text after a failed save and saves it on a retry", async () => {
  const { session, close } = field("old");
  session.type("mine");
  session.blur();
  session.receive("mine");
  answers[0]?.reject(new TaskboardApiError(0, "network", "offline"));
  await settle();
  session.receive("old");
  expect(session.getView()).toMatchObject({ text: "mine", unsaved: true, error: "offline" });
  expect(readDraftRecord(KEY)).toMatchObject({ value: "mine", base: "old" });

  void session.commit();
  expect(save).toHaveBeenLastCalledWith("mine", "old");
  answers[1]?.resolve("mine");
  await settle();
  expect(session.getView()).toMatchObject({ unsaved: false, error: null });
  expect(readDraftRecord(KEY)).toBeNull();
  close();
});

it("saves what was typed during a save against that save's result", async () => {
  const { session, close } = field("a");
  session.type("ab");
  void session.commit();
  session.type("abc");
  void session.commit();
  expect(save).toHaveBeenCalledTimes(1);
  answers[0]?.resolve("ab");
  await settle();
  expect(save).toHaveBeenLastCalledWith("abc", "ab");
  answers[1]?.resolve("abc");
  await settle();
  close();
});

it("picks up a save in flight when the task is closed and reopened", async () => {
  const first = field("old");
  first.session.type("mine");
  first.session.blur();
  first.close();
  const second = field("mine");
  expect(second.session).toBe(first.session);
  answers[0]?.reject(new Error("no"));
  await settle();
  expect(second.session.getView()).toMatchObject({ text: "mine", unsaved: true });
  second.close();
});

it("asks the server about a draft that the cache already shows as saved", async () => {
  writeDraftRecord(KEY, { value: "mine", base: "old" });
  const { close } = field("mine", { savesOnOpen: true });
  expect(save).toHaveBeenCalledWith("mine", "old");
  answers[0]?.resolve("mine");
  await settle();
  close();
});

it("keeps asking about a draft of unknown start after closing and reopening", () => {
  writeDraftRecord(KEY, { value: "mine", base: null });
  for (let visit = 0; visit < 3; visit++) {
    const { session, close } = field("newer");
    expect(session.getView()).toMatchObject({ text: "mine", theirs: "newer" });
    session.blur();
    close();
  }
  expect(save).not.toHaveBeenCalled();
});

it("removes only a stored draft it wrote or loaded itself", () => {
  const { session, close } = field("old");
  // Another tab with the same field open.
  writeDraftRecord(KEY, { value: "other tab", base: "old" });
  session.blur();
  session.receive("newer");
  expect(readDraftRecord(KEY)?.value).toBe("other tab");
  close();

  writeDraftRecord(KEY, null);
  const loaded = field("old");
  loaded.session.type("mine");
  loaded.session.revert();
  expect(readDraftRecord(KEY)).toBeNull();
  loaded.close();
});

it("saves a draft left by a reload by itself only when the field asks for it", async () => {
  writeDraftRecord(KEY, { value: "mine", base: "old" });
  const property = field("old");
  expect(save).not.toHaveBeenCalled();
  property.close();
  const { session, close } = field("old", { savesOnOpen: true });
  expect(session.getView()).toMatchObject({ text: "mine", saving: true, unsaved: false });
  expect(save).toHaveBeenCalledWith("mine", "old");
  answers[0]?.resolve("mine");
  await settle();
  expect(session.getView()).toMatchObject({ saving: false, unsaved: false });
  close();
});

it("keeps the sent text in the draft and takes it as the start when the save arrived", async () => {
  const { session, close } = field("old");
  session.type("mine");
  void session.commit();
  session.type("mine more");
  expect(readDraftRecord(KEY)).toMatchObject({ value: "mine more", base: "old", sent: "mine" });
  answers[0]?.reject(new TaskboardApiError(0, "network", "offline"));
  await settle();
  expect(readDraftRecord(KEY)).toMatchObject({ value: "mine more", base: "old", sent: "mine" });
  close();

  const reopened = field("mine", { savesOnOpen: true });
  expect(reopened.session.getView().text).toBe("mine more");
  expect(save).toHaveBeenLastCalledWith("mine more", "mine");
  answers[1]?.resolve("mine more");
  await settle();
  expect(reopened.session.getView()).toMatchObject({ text: "mine more", unsaved: false });
  reopened.close();
});

it("rewrites its own unsaved draft when another tab removed the stored one", () => {
  const { session, close } = field("old");
  session.type("mine");
  session.receive("newer");
  expect(session.getView()).toMatchObject({ text: "mine", theirs: "newer" });
  writeDraftRecord(KEY, null);
  session.flush();
  expect(readDraftRecord(KEY)).toMatchObject({ value: "mine", base: "old" });
  close();
});
