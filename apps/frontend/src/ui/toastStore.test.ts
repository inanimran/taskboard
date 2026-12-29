import { expect, it, vi } from "vitest";
import { ToastStore } from "./toastStore";

const titles = (store: ToastStore) => store.getStack().map((entry) => entry.members.at(-1)?.title);

it("keeps what happens in a workspace off screen for when it is shown again, and only failures", () => {
  const elsewhere = vi.fn();
  const work = new ToastStore(elsewhere);
  work.toast({ title: "Completed Buy milk" });
  work.setShown(false);
  expect(titles(work)).toEqual([]);

  work.toast({ title: "Created WEB-1" });
  expect(elsewhere).not.toHaveBeenCalled();
  work.toast({ title: "Could not save the title of WEB-2", variant: "danger" });
  expect(elsewhere).toHaveBeenCalledTimes(1);
  work.setShown(true);
  expect(titles(work)).toEqual(["Could not save the title of WEB-2"]);
});

it("undoes only what was done in the same workspace", async () => {
  const [work, home] = [new ToastStore(), new ToastStore()];
  const undo = vi.fn(() => true);
  work.toast({ title: "Deleted Buy milk", action: { label: "Undo", onClick: undo } });
  work.setShown(false);
  expect(home.undoNewest()).toBe(false);
  expect(undo).not.toHaveBeenCalled();
  work.setShown(true);
  expect(work.undoNewest()).toBe(true);
  await vi.waitFor(() => expect(undo).toHaveBeenCalledTimes(1));
});
