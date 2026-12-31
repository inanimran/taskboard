// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { anchorAt } from "../../../lib/linkPlace";
import { type UploadPlace, uploadMessage } from "../../../lib/uploadQueue";

const fileId = (nth: number) => `0f8fad5b-d9cb-469f-a165-70867728950${nth}`;
const link = (nth: number) => `[${nth}.pdf](/api/v1/files/${fileId(nth)})`;

const loadModules = async () => ({
  ...(await import("../../../api/scope")),
  ...(await import("../autosave")),
  ...(await import("../commentSends")),
  ...(await import("../drafts")),
  ...(await import("./uploads")),
});
let page: Awaited<ReturnType<typeof loadModules>>;

/** Descriptions on the server by workspace and task, and the uploads that wait for their answer. */
let notes: Record<string, string>;
let arrive: (() => void)[];
/** Runs before the server takes the next description, as somebody else who saves first. */
let beforeSave: (() => void) | null;
/** Whether the server refuses to save descriptions. */
let refuse: boolean;
let sentFiles: number;
/** Whether a description is saved without the answer getting through. */
let loseAnswer: boolean;
/** Holds back what the server says about a task. */
let reading: Promise<void> | null;

const taskAt = (place: string) => {
  const id = place.split("/")[1];
  return { id, identifier: `WEB-${id}`, notes: notes[place], attachments: [] };
};

class FakeUpload {
  status = 201;
  responseText = "";
  upload = {};
  onload = () => {};
  onloadend = () => {};
  isAttached = false;
  open(_method: string, url: string) {
    this.isAttached = url.endsWith("attach=true");
  }
  setRequestHeader() {}
  abort() {}
  send() {
    sentFiles += 1;
    const file = { id: fileId(sentFiles), name: `${sentFiles}.pdf`, contentType: "application/pdf" };
    const attachment = this.isAttached ? { id: "a1", taskId: "t1", file } : null;
    this.responseText = JSON.stringify({ file: { ...file, size: 1, hasPreview: false }, attachment });
    arrive.push(() => {
      this.onload();
      this.onloadend();
    });
  }
}

beforeEach(async () => {
  notes = { "w1/t1": "One\nTwo", "w1/t2": "Other task", "w2/t1": "Other workspace" };
  arrive = [];
  beforeSave = null;
  refuse = false;
  sentFiles = 0;
  loseAnswer = false;
  reading = null;
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const [, workspace, task] = /workspaces\/([^/]+)\/tasks\/([^/?]+)$/.exec(url) ?? [];
    const place = `${workspace}/${task}`;
    if (!task) return Response.json([]);
    if (init.method === "PATCH") {
      if (refuse) return Response.json({ error: { code: "internal", message: "No" } }, { status: 500 });
      const somebodyElse = beforeSave;
      beforeSave = null;
      somebodyElse?.();
      const { notes: next, expected } = JSON.parse(String(init.body));
      if ((expected?.notes ?? "") !== notes[place]) {
        const error = { code: "stale_write", message: "Changed", details: { task: taskAt(place) } };
        return Response.json({ error, task: taskAt(place) }, { status: 409 });
      }
      notes[place] = next;
      if (loseAnswer) {
        loseAnswer = false;
        throw new TypeError("Failed to fetch");
      }
    } else await reading;
    return Response.json(taskAt(place));
  });
  // Other tests may have left the shared ones signed out.
  vi.resetModules();
  page = await loadModules();
});
afterEach(() => {
  page.uploads.removeAll(() => true);
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** Chooses a file for each position in `text`. */
const start = async (place: UploadPlace, text = "", at: number[] = [0]) => {
  const { key: scope } = page.openScope("user:ann", "w1");
  arrive = [];
  sentFiles = 0;
  page.uploads.add(
    at.map((position, index) => ({
      ...{ scope, taskId: "t1", task: "WEB-1", place },
      file: new File(["x"], `${index + 1}.pdf`),
      anchor: anchorAt(text, position),
    })),
    null,
  );
  await vi.waitFor(() => expect(arrive).toHaveLength(at.length));
  return scope;
};
const finish = async (order = [0]) => {
  for (const index of order) arrive[index]?.();
  await vi.waitFor(() => expect(page.uploads.all()).toEqual([]));
};
const retry = async () => {
  page.uploads.retry(page.uploads.all()[0]?.id ?? "");
  await finish([]);
};
const fail = async () => {
  arrive[0]?.();
  await vi.waitFor(() => expect(page.uploads.all().map(({ state }) => state)).toEqual(["failed"]));
};

it("puts a file into the description it was chosen for, although others are open now", async () => {
  await start("notes", "One\nTwo", [3]);
  page.openScope("user:ann", "w2");
  const wrong = vi.fn(() => true);
  const close = [
    page.registerNotes("user:ann:w1", "t2", wrong),
    page.registerNotes("user:ann:w2", "t1", wrong),
  ];
  await finish();
  for (const stop of close) stop();
  expect(wrong).not.toHaveBeenCalled();
  expect(notes).toEqual({
    "w1/t1": `One\n${link(1)}\nTwo`,
    "w1/t2": "Other task",
    "w2/t1": "Other workspace",
  });
});

it("keeps every link and what others wrote when all of it reaches a closed description at once", async () => {
  await start("notes", "One\nTwo", [3, 7]);
  notes["w1/t1"] = "New\nOne\nTwo";
  beforeSave = () => {
    notes["w1/t1"] = "New\nOne\nTwo\nThree";
  };
  await finish([0, 1]);
  expect(notes["w1/t1"]).toBe(`New\nOne\n${link(1)}\nTwo\n${link(2)}\nThree`);
});

it("keeps files that were chosen together in their order, whichever arrives first", async () => {
  const orders = [
    [0, 1],
    [1, 0],
  ];
  for (const order of orders) {
    notes["w1/t1"] = "One\nTwo";
    await start("notes", "One\nTwo", [3, 3]);
    await finish(order);
    expect(notes["w1/t1"]).toBe(`One\n${link(1)}\n${link(2)}\nTwo`);
  }
});

it("says when a link could not be added, and tries only that again", async () => {
  const scope = await start("notes", "One\nTwo", [3]);
  refuse = true;
  await fail();
  const [upload] = page.uploads.all();
  expect(upload && uploadMessage(upload, String)).toBe("Couldn't add 1.pdf to the description");
  expect(page.readDraftRecord(page.draftKeyIn({ key: scope }, "t1:notes"))).toBeNull();
  refuse = false;
  await retry();
  expect(sentFiles).toBe(1);
  expect(notes["w1/t1"]).toBe(`One\n${link(1)}\nTwo`);
});

it("adds the link to the person's own unsaved text, and tells when that stays unsaved", async () => {
  const scope = await start("notes", "One\nTwo and mine", [3]);
  const kept = vi.fn();
  page.onLinkKept(kept);
  const key = page.draftKeyIn({ key: scope }, "t1:notes");
  page.openSession(key, "One\nTwo").type("One\nTwo and mine");
  notes["w1/t1"] = "Theirs";
  await finish();
  expect(notes["w1/t1"]).toBe("Theirs");
  expect(page.readDraftRecord(key)?.value).toBe(`One\n${link(1)}\nTwo and mine`);
  expect(kept).toHaveBeenCalledWith(expect.objectContaining({ task: "WEB-1", conflict: true }));
});

it("adds files to the comment that waits in its task", async () => {
  const scope = await start("comment", "", [0, 0]);
  await finish([0, 1]);
  expect(page.readDraftRecord(page.commentKey(scope, "t1"))?.value).toBe(`${link(1)}\n${link(2)}`);
  expect(page.readDraftRecord(page.commentKey(scope, "t2"))).toBeNull();
});

it("keeps a file for a comment that is no longer being edited until it is again", async () => {
  const scope = await start("edit:c1");
  await fail();
  const key = page.draftKeyIn({ key: scope }, "t1:comment-edit:c1");
  page.writeDraftRecord(key, { value: "Look", base: "Look" });
  await retry();
  expect(page.readDraftRecord(key)).toMatchObject({ value: `Look\n${link(1)}`, base: "Look" });
});

it("shows an attachment on its task at once", async () => {
  const { qc } = page.openScope("user:ann", "w1");
  for (const id of ["t1", "t2"]) qc.setQueryData(["task", `WEB-${id}`], taskAt(`w1/${id}`));
  await start("task");
  await finish();
  const shown = (task: string) => qc.getQueryData<{ attachments: { id: string }[] }>(["task", task]);
  expect(shown("WEB-t1")?.attachments.map(({ id }) => id)).toEqual(["a1"]);
  expect(shown("WEB-t2")?.attachments).toEqual([]);
});

/** The description's field in the pane, without its editor. */
const openPane = (scope: string, save: (next: string, expected: string) => Promise<string>) => {
  const session = page.openSession(page.draftKeyIn({ key: scope }, "t1:notes"), "One\nTwo");
  session.handlers = {
    label: "notes",
    save,
    currentValue: (error) => (error as { task?: { notes: string } }).task?.notes ?? null,
    onFailed: () => {},
  };
  return { session, close: session.attach() };
};
const saveNotes = (scope: string) => async (next: string, expected: string) => {
  const patch = { notes: next, expected: { notes: expected } };
  return (await page.findScope(scope)?.api.tasks.update("t1", patch))?.notes ?? "";
};

it("waits for the last save of the pane before it adds a link", async () => {
  const scope = await start("notes", "One\nTwo", [3]);
  let endSave = () => {};
  const { session, close } = openPane(scope, async (next, expected) => {
    await new Promise<void>((resolve) => {
      endSave = resolve;
    });
    return await saveNotes(scope)(next, expected);
  });
  session.type("One\nTwo and mine");
  void session.commit();
  close();
  arrive[0]?.();
  await vi.waitFor(() => expect(page.uploads.all()[0]?.state).toBe("finishing"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(session.getView().text).toBe("One\nTwo and mine");
  expect(page.uploads.all()).toHaveLength(1);
  endSave();
  await finish([]);
  expect(notes["w1/t1"]).toBe(`One\n${link(1)}\nTwo and mine`);
});

it("puts the link on top of what others wrote also while the pane still loads its editor", async () => {
  const scope = await start("notes", "One\nTwo", [3]);
  const { session, close } = openPane(scope, saveNotes(scope));
  beforeSave = () => {
    notes["w1/t1"] = "One\nTwo\nThree";
  };
  await finish();
  expect(notes["w1/t1"]).toBe(`One\n${link(1)}\nTwo\nThree`);
  expect(session.getView()).toMatchObject({ theirs: null, unsaved: false });
  close();
});

it("adds a link once when the answer to saving it got lost", async () => {
  await start("notes", "One\nTwo", [3]);
  loseAnswer = true;
  arrive[0]?.();
  await vi.waitFor(() => expect(page.uploads.all()).toEqual([]), { timeout: 5000 });
  expect(notes["w1/t1"]).toBe(`One\n${link(1)}\nTwo`);
});

it("adds nothing for an upload that is cancelled while it looks for its place", async () => {
  await start("notes", "One\nTwo", [3]);
  let endReading = () => {};
  reading = new Promise((resolve) => {
    endReading = resolve;
  });
  arrive[0]?.();
  await vi.waitFor(() => expect(page.uploads.all()[0]?.state).toBe("finishing"));
  page.uploads.remove(page.uploads.all()[0]?.id ?? "");
  endReading();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(notes["w1/t1"]).toBe("One\nTwo");
});

it("gives up with a way to try again when others keep changing the description", async () => {
  await start("notes", "One\nTwo", [3]);
  const change = () => {
    notes["w1/t1"] += ".";
    beforeSave = change;
  };
  beforeSave = change;
  await fail();
  beforeSave = null;
  await retry();
  expect(notes["w1/t1"]).toBe(`One\n${link(1)}\nTwo.....`);
});

it("leaves it to the pane on screen to tell that its text is not saved", async () => {
  const scope = await start("notes", "One\nTwo", [3]);
  const kept = vi.fn();
  page.onLinkKept(kept);
  const { session, close } = openPane(scope, saveNotes(scope));
  refuse = true;
  await finish();
  expect(session.getView()).toMatchObject({ text: `One\n${link(1)}\nTwo`, unsaved: true });
  expect(kept).not.toHaveBeenCalled();
  close();
});

it("does not add a file twice to a comment being edited", async () => {
  const scope = await start("edit:c1");
  const key = page.draftKeyIn({ key: scope }, "t1:comment-edit:c1");
  const value = link(1).replace("1.pdf", "the plan");
  page.writeDraftRecord(key, { value, base: "Look" });
  await finish();
  expect(page.readDraftRecord(key)?.value).toBe(value);
});
