import { describe, expect, it } from "vitest";
import { createLatestSender } from "./latestSender";

function setup() {
  const sent: { value: string; resolve: () => void; reject: (error: Error) => void }[] = [];
  const sender = createLatestSender(
    (value: string) =>
      new Promise<string>((resolve, reject) => {
        sent.push({ value, resolve: () => resolve(value), reject });
      }),
  );
  return { sent, sender };
}

describe("latest sender", () => {
  it("sends one value at a time and skips the ones a newer value replaced", async () => {
    const { sent, sender } = setup();
    const results = [sender.push("a"), sender.push("b"), sender.push("c")];
    expect(sent.map((item) => item.value)).toEqual(["a"]);
    sent[0]?.resolve();
    expect(await results[0]).toBe("a");
    expect(sent.map((item) => item.value)).toEqual(["a", "c"]);
    expect(sender.isBusy()).toBe(true);
    sent[1]?.resolve();
    expect(await Promise.all(results.slice(1))).toEqual(["c", "c"]);
    expect(sender.isBusy()).toBe(false);
  });

  it("lets a failed value end like the newer one that holds its change", async () => {
    const { sent, sender } = setup();
    const first = sender.push("a");
    const second = sender.push("b");
    sent[0]?.reject(new Error("offline"));
    await Promise.resolve();
    await Promise.resolve();
    sent[1]?.resolve();
    expect(await Promise.all([first, second])).toEqual(["b", "b"]);
  });

  it("rejects everything unsaved, newest first, and works again afterwards", async () => {
    const { sent, sender } = setup();
    const order: string[] = [];
    const first = sender.push("a").catch(() => order.push("a"));
    const second = sender.push("b").catch(() => order.push("b"));
    sent[0]?.reject(new Error("offline"));
    await Promise.resolve();
    await Promise.resolve();
    sent[1]?.reject(new Error("offline"));
    await Promise.all([first, second]);
    expect(order).toEqual(["b", "a"]);

    const third = sender.push("c");
    sent[2]?.resolve();
    expect(await third).toBe("c");
  });
});
