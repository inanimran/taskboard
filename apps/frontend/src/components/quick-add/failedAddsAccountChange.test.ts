import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuickCreateVars } from "../../api/hooks/quickAdd";

class FakeStorage {
  [key: string]: unknown;
  getItem(key: string) {
    return Object.hasOwn(this, key) ? (this[key] as string) : null;
  }
  setItem(key: string, value: string) {
    this[key] = value;
  }
  removeItem(key: string) {
    delete this[key];
  }
}

const vars = {
  input: { title: "Buy milk", boardId: "b1" },
  board: { id: "b1", key: "WEB", name: "Website" },
  labels: [],
  tz: "UTC",
} as unknown as QuickCreateVars;

beforeEach(() => {
  vi.stubGlobal("sessionStorage", new FakeStorage());
  vi.stubGlobal("localStorage", new FakeStorage());
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("failed adds", () => {
  const keep = { place: "home", text: "Buy milk", message: "offline", vars };

  it("of the previous account go when another account signs in here", async () => {
    const { hearMe, meOf } = await import("../../testing");
    const { failedAddsOf, hasFailedAdds } = await import("./failedAdds");
    hearMe(meOf("alex"));
    failedAddsOf("user:alex:w1").keep(keep);
    expect(hasFailedAdds()).toBe(true);
    hearMe(meOf("blair"));
    expect(hasFailedAdds()).toBe(false);
    expect(hasFailedAdds("user:alex")).toBe(false);
  });

  it("hold a text from the moment it is sent, and show it when the answer never came", async () => {
    const { failedAddsOf } = await import("./failedAdds");
    const store = failedAddsOf("user:alex:w1");
    const sent = { place: "home", text: "Buy milk", vars: { ...vars, idempotencyKey: "k1" } };
    const id = store.startSending(sent);
    expect(store.all()).toMatchObject([{ id, sending: true }]);
    store.resolve(id, "Buy milk");
    expect(store.all()).toEqual([]);

    store.startSending(sent);
    vi.resetModules();
    const [again] = (await import("./failedAdds")).failedAddsOf("user:alex:w1").all();
    // Under the same key, so an add that did arrive is not made twice.
    expect(again).toMatchObject({ text: "Buy milk", vars: { idempotencyKey: "k1" } });
    expect(again).not.toHaveProperty("sending");
    expect(again?.message).toMatch(/had not answered/);
  });

  it("can be tried again after their workspace was lost, since no answer comes any more", async () => {
    const { hearMe, meOf, openWorkspaceFor } = await import("../../testing");
    const { failedAddsOf } = await import("./failedAdds");
    const { key } = openWorkspaceFor("alex");
    const store = failedAddsOf(key);
    const failed = store.keep(keep);
    store.startSending({ place: "home", text: "Call Sam", vars });
    expect(store.beginSend(failed.id)).toBe(true);
    expect(store.beginSend(failed.id)).toBe(false);
    hearMe(meOf("alex", []));
    expect(store.beginSend(failed.id)).toBe(true);
    expect(store.all().map(({ text, sending }) => [text, sending])).toEqual([
      ["Buy milk", undefined],
      ["Call Sam", undefined],
    ]);
  });

  it("stay in the workspace they were typed in, also over a reload", async () => {
    const { failedAddsOf, scopesWithFailedAdds } = await import("./failedAdds");
    failedAddsOf("user:alex:w1").keep(keep);
    expect(failedAddsOf("user:alex:w2").all()).toEqual([]);
    vi.resetModules();
    const again = await import("./failedAdds");
    expect(again.failedAddsOf("user:alex:w1").all()).toMatchObject([{ text: "Buy milk" }]);
    expect(again.failedAddsOf("user:alex:w2").all()).toEqual([]);
    expect(scopesWithFailedAdds("user:alex")).toEqual(["user:alex:w1"]);
  });
});
