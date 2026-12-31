// @vitest-environment happy-dom
import type { Task } from "@taskboard/client";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { stopTest, test, until } from "../../../testingSteps";

/** The parts of a task's pane that wait for files, on a server that answers when the test says so. */

const file = { id: "0f8fad5b-d9cb-469f-a165-708677289501", name: "plan.pdf", size: 1, hasPreview: false };
const attachment = {
  id: "a1",
  taskId: "t1",
  createdAt: "",
  file: { ...file, contentType: "application/pdf" },
};
const task = { id: "t1", identifier: "WEB-1", boardId: "b1", notes: "", attachments: [attachment] };

let sent: { method: string; path: string; body: string }[];
let arrive: (() => void) | undefined;
let refuse: boolean;
let isRemoved: boolean;
let root: Root;

class FakeUpload {
  status = 201;
  responseText = JSON.stringify({ file: attachment.file, attachment: null });
  upload = {};
  onload = () => {};
  onloadend = () => {};
  open() {}
  setRequestHeader() {}
  abort() {}
  send() {
    arrive = () => this.onload();
  }
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal("XMLHttpRequest", FakeUpload);
  sent = [];
  arrive = undefined;
  refuse = false;
  isRemoved = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^.*\/w1/, "");
    const { method = "GET" } = init;
    if (method === "GET") {
      if (/^\/tasks\/t1(\?|$)/.test(path))
        return Response.json({ ...task, attachments: isRemoved ? [] : [attachment] });
      return Response.json(path === "/boards" ? [{ id: "b1" }] : []);
    }
    sent.push({ method, path, body: String(init.body) });
    if (refuse) return Response.json({ error: { code: "internal", message: "No" } }, { status: 500 });
    if (path.startsWith("/attachments/")) isRemoved = method === "DELETE";
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(
      path.endsWith("/restore") ? { restored: { attachment: 1 } } : { id: "c1", body: "" },
    );
  });
});

afterEach(async () => {
  await stopTest();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

const loadModules = async () => ({
  ...(await import("../../../lib/workspace")),
  ...(await import("../../../testing")),
  ...(await import("../../../ui")),
  ...(await import("../CommentComposer")),
  ...(await import("./AttachmentsSection")),
  ...(await import("./paneFiles")),
  ...(await import("../../../api/hooks")),
  ...(await import("./uploads")),
});
type Modules = Awaited<ReturnType<typeof loadModules>>;

function Pane({ modules }: { modules: Modules }) {
  const { PaneFilesProvider, AttachmentsSection, CommentComposer } = modules;
  const shown = modules.useTask("t1").data as Task;
  return (
    <PaneFilesProvider task={shown} pane={null}>
      <AttachmentsSection task={shown} />
      <CommentComposer task={shown} onPosted={() => {}} />
    </PaneFilesProvider>
  );
}

async function open(files = { enabled: true, maxBytes: null, canOpen: true }) {
  vi.resetModules();
  const modules = await loadModules();
  const { WorkspaceProvider, ToastProvider, uploads, hearMe, meOf, openWorkspaceFor, workspaceOf } = modules;
  const workspace = workspaceOf("w1");
  const scope = openWorkspaceFor("ann", workspace);
  hearMe({ ...meOf("ann", [workspace]), files });
  scope.qc.setQueryData(["task", "t1"], task);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <ToastProvider>
        <WorkspaceProvider workspace={workspace} scope={scope}>
          <Pane modules={modules} />
        </WorkspaceProvider>
      </ToastProvider>,
    ),
  );
  const field = document.querySelector("textarea") as HTMLTextAreaElement;
  return {
    field,
    choose: () =>
      act(async () => {
        const chosen = new File(["x"], file.name);
        uploads.add(
          [{ scope: scope.key, taskId: "t1", task: "WEB-1", place: "comment", file: chosen }],
          null,
        );
      }),
    send: () =>
      act(async () => {
        field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
      }),
    press: async (name: string) => {
      const find = () =>
        [...document.querySelectorAll("button")].find((button) =>
          (button.getAttribute("aria-label") ?? button.textContent)?.startsWith(name),
        );
      await until(() => expect(find()).toBeDefined());
      await act(async () => find()?.click());
    },
    attached: () => document.querySelectorAll("[data-attachment]").length,
  };
}

test("sends a comment only when its files are there, and leaves the cursor where it is", async () => {
  const pane = await open();
  await act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value") ?? {};
    set?.call(pane.field, "Look\n");
    pane.field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await pane.choose();
  await until(() => expect(arrive).toBeDefined());
  await pane.send();
  expect(sent).toEqual([]);
  pane.field.focus();
  pane.field.setSelectionRange(2, 2);
  await act(async () => arrive?.());
  await until(() => expect(pane.field.value).toBe(`Look\n[plan.pdf](/api/v1/files/${file.id})`));
  expect(pane.field.selectionStart).toBe(2);
  await pane.send();
  await until(() => expect(sent.map(({ path }) => path)).toEqual(["/tasks/t1/comments"]));
  expect(JSON.parse(sent[0]?.body ?? "").body).toContain(file.id);
});

test("takes an attachment away at once, with undo, and puts it back when that fails", async () => {
  const pane = await open();
  await pane.press("Remove plan.pdf");
  await until(() => expect(pane.attached()).toBe(0));
  await pane.press("Undo");
  await until(() => expect(pane.attached()).toBe(1));
  expect(sent.at(-1)?.path).toBe("/attachments/a1/restore");
  refuse = true;
  await pane.press("Remove plan.pdf");
  await until(() => expect(pane.attached()).toBe(1));
  expect(document.body.textContent).toContain("Could not remove plan.pdf");
});

test("shows attachments without a way to change them when only uploads are turned off", async () => {
  const names = () =>
    [...document.querySelectorAll("[data-attachment] a")].map((a) => a.getAttribute("aria-label"));
  const pane = await open({ enabled: false, maxBytes: null, canOpen: true });
  await until(() => expect(pane.attached()).toBe(1));
  expect(names()).toContain("Download plan.pdf");
  expect(
    document.querySelector("button:is([aria-label^=Remove], [aria-label^=Add], [aria-label^=Attach])"),
  ).toBeNull();
  await act(async () => root.unmount());
  expect((await open({ enabled: false, maxBytes: null, canOpen: false })).attached()).toBe(0);
});
