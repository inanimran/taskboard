import { TaskboardApiError } from "@taskboard/client";
import { beforeEach, expect, it, vi } from "vitest";
import { type AutosaveSession, canRetrySave, openSession, retryUnsavedDrafts } from "./autosave";
import {
  type DraftBlock,
  type DraftRecord,
  draftAfterSendFailure,
  draftBlockAfterAnswer,
  draftBlockAfterFetch,
  draftBlockAfterSignOut,
  followStoredDraft,
  nextDraftIdempotencyKey,
  readDraftRecord,
  writeDraftRecord,
} from "./drafts";

const KEY = "t1:notes";
let answers: Array<{ resolve: (saved: string) => void; reject: (error: unknown) => void }>;
const save = vi.fn((_next: string, _expected: string) => {
  return new Promise<string>((resolve, reject) => answers.push({ resolve, reject }));
});
const onFailed = vi.fn();

function field(
  server: string,
  options: { savesOnOpen?: boolean; pauseMs?: number } = {},
  key = KEY,
): { session: AutosaveSession; close: () => void } {
  const session = openSession(key, server);
  session.handlers = {
    label: "notes",
    save,
    onFailed,
    currentValue: () => null,
    ...(options.savesOnOpen ? { savesOnOpen: true } : {}),
    ...(options.pauseMs !== undefined ? { pauseMs: options.pauseMs } : {}),
  };
  return { session, close: session.attach() };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  answers = [];
  vi.clearAllMocks();
  return () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  };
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

it("keeps sent text through a failed send", () => {
  expect(draftAfterSendFailure("first", null)).toBe("first");
  expect(draftAfterSendFailure("first", "first")).toBe("first");
  expect(draftAfterSendFailure("first", "second")).toBe("first\n\nsecond");
  expect(draftAfterSendFailure("first", "second", " ")).toBe("first second");
});

it("keeps an idempotency key through a reload and makes a new one after an edit", () => {
  writeDraftRecord("sender:comment", { value: "mine", idempotencyKey: "key-1" });
  const reloaded = readDraftRecord("sender:comment");
  expect(nextDraftIdempotencyKey(reloaded, "mine", false, () => "key-2")).toBe("key-1");
  expect(nextDraftIdempotencyKey(reloaded, "mine more", false, () => "key-2")).toBe("key-2");
  expect(nextDraftIdempotencyKey(reloaded, "mine", true, () => "key-2")).toBe("key-2");
  expect(nextDraftIdempotencyKey(reloaded, null, false, () => "key-2")).toBeNull();
});

it("blocks drafts only on a deliberate sign-out and lifts only on a later signed-in answer", () => {
  const open: DraftBlock = { blocked: false, epoch: 0, fetch: -1 };
  expect(draftBlockAfterSignOut(open, false)).toEqual(open);
  const fetching = draftBlockAfterFetch(open);
  const signedOut = draftBlockAfterSignOut(fetching, true);
  expect(signedOut.blocked).toBe(true);
  // The answer of a request that began before the sign-out must not lift it.
  expect(draftBlockAfterAnswer(signedOut, true, fetching.fetch).blocked).toBe(true);
  // A request that began after it does.
  const later = draftBlockAfterFetch(signedOut);
  expect(draftBlockAfterAnswer(later, true, later.fetch).blocked).toBe(false);
  expect(draftBlockAfterAnswer(signedOut, false, signedOut.epoch).blocked).toBe(true);
});

it("follows a foreign clear only while this tab has not changed the text", () => {
  const mine: DraftRecord = {
    value: "mine",
    base: null,
    sent: null,
    idempotencyKey: "key-1",
    savedAt: 1,
  };
  expect(followStoredDraft({ record: mine, changed: false }, null)).toEqual({
    record: null,
    changed: false,
  });
  expect(followStoredDraft({ record: mine, changed: true }, null)).toEqual({
    record: mine,
    changed: true,
  });
});

it("gives merged failed text a new key when another tab replaced the draft", () => {
  const replaced: DraftRecord = {
    value: "newer",
    base: null,
    sent: null,
    idempotencyKey: "key-other",
    savedAt: 1,
  };
  const merged = draftAfterSendFailure("sent", replaced.value);
  expect(merged).toBe("sent\n\nnewer");
  expect(nextDraftIdempotencyKey(replaced, merged, false, () => "key-new")).toBe("key-new");
});

it("keeps a running save and its text when the session expires for the same person", async () => {
  const { queryClient, signOutLocally } = await import("../../api/client");
  const { queryKeys } = await import("../../api/keys");
  const auth = {
    user: {
      id: "account-a",
      username: "alex",
      email: "alex@example.com",
      role: "member" as const,
      disabledAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    token: null,
  };
  queryClient.setQueryData(queryKeys.auth, auth);
  const { session, close } = field("old");
  session.type("mine");
  void session.commit();
  expect(session.getView()).toMatchObject({ saving: true });

  signOutLocally();
  queryClient.setQueryData(queryKeys.auth, auth);
  answers[0]?.resolve("mine");
  await settle();
  expect(session.getView()).toMatchObject({ text: "mine", saving: false, unsaved: false });
  const reopened = field("mine");
  expect(reopened.session).toBe(session);
  reopened.close();
  close();
});

it("retries only failures that can pass", () => {
  expect(canRetrySave(new TaskboardApiError(0, "network", "offline"))).toBe(true);
  expect(canRetrySave(new TaskboardApiError(429, "rate_limited", "slow down"))).toBe(true);
  expect(canRetrySave(new TaskboardApiError(500, "server", "boom"))).toBe(true);
  expect(canRetrySave(new TaskboardApiError(503, "unavailable", "away"))).toBe(true);
  expect(canRetrySave(new TaskboardApiError(400, "bad_request", "no"))).toBe(false);
  expect(canRetrySave(new TaskboardApiError(401, "unauthorized", "no"))).toBe(false);
  expect(canRetrySave(new TaskboardApiError(403, "forbidden", "no"))).toBe(false);
  expect(canRetrySave(new TaskboardApiError(404, "not_found", "no"))).toBe(false);
  expect(canRetrySave(new TaskboardApiError(422, "invalid", "no"))).toBe(false);
  expect(canRetrySave(new Error("boom"))).toBe(false);
});

it("retries a pause save that failed once the pause is over", async () => {
  const { session, close } = field("old", { pauseMs: 1000 }, "pause1:notes");
  session.type("mine");
  await vi.advanceTimersByTimeAsync(999);
  expect(save).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(save).toHaveBeenCalledTimes(1);
  answers[0]?.reject(new TaskboardApiError(0, "network", "offline"));
  await settle();
  expect(session.getView()).toMatchObject({ text: "mine", unsaved: true, error: "offline" });

  retryUnsavedDrafts("notes");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith("mine", "old");
  answers[1]?.resolve("mine");
  await settle();
  expect(session.getView()).toMatchObject({ text: "mine", unsaved: false, error: null });
  close();
});

it("retries only unsaved notes drafts once after the connection returns", async () => {
  const notes = field("old", {}, "retry1:notes");
  notes.session.type("mine");
  void notes.session.commit();
  answers[0]?.reject(new TaskboardApiError(0, "network", "offline"));
  await settle();
  expect(save).toHaveBeenCalledTimes(1);

  const title = field("old", {}, "retry1:title");
  title.session.type("mine");

  writeDraftRecord("retry2:notes", { value: "mine", base: "older" });
  const conflict = field("old", {}, "retry2:notes");
  expect(conflict.session.getView()).toMatchObject({ theirs: "old" });

  retryUnsavedDrafts("notes");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith("mine", "old");
  answers[1]?.resolve("mine");
  await settle();
  expect(notes.session.getView()).toMatchObject({ text: "mine", unsaved: false, error: null });
  expect(title.session.getView()).toMatchObject({ text: "mine", unsaved: true });
  expect(conflict.session.getView()).toMatchObject({ text: "mine", theirs: "old" });
  notes.close();
  title.close();
  conflict.close();
});

it("sends nothing while it is held, keeps the text, and saves it over the value that came back", async () => {
  const { session, close } = field("old", { pauseMs: 100 });
  if (session.handlers) session.handlers.held = true;
  session.type("mine");
  await vi.advanceTimersByTimeAsync(1000);
  session.blur();
  session.flush();
  await settle();
  expect(save).not.toHaveBeenCalled();
  expect(readDraftRecord(KEY)?.value).toBe("mine");
  if (session.handlers) session.handlers.held = false;
  void session.commit();
  await settle();
  expect(save).toHaveBeenCalledWith("mine", "old");
  answers[0]?.resolve("mine");
  await settle();
  expect(session.getView().unsaved).toBe(false);
  close();
});
