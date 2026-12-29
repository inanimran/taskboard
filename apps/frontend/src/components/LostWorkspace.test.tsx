// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { Board, Workspace } from "@taskboard/client";
import { act, type ReactNode, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { queryClient, signOutLocally } from "../api/client";
import type { Me } from "../api/me";
import { openScope, type WorkspaceScope } from "../api/scope";
import {
  forgetTexts,
  hasUnsavedText,
  leftBehindTexts,
  rememberNames,
  unsavedTexts,
  useTypedText,
} from "../lib/unsavedTexts";
import { WorkspaceProvider } from "../lib/workspace";
import { hearMe, meOf, workspaceOf } from "../testing";
import { step, stopTest, test, until } from "../testingSteps";
import { ToastProvider } from "../ui";
import { EditBoardDialog } from "./board/BoardHeader";
import { LeftBehindTexts, ReturnedTexts } from "./LeftBehindTexts";
import { draftKeyIn, useDraftSender, writeDraft } from "./task-pane/drafts";
import { LostWorkspace } from "./WorkspaceRoute";

const work = workspaceOf("w1", { name: "Northstar Labs", slug: "northstar" });
const home = workspaceOf("w2", { name: "Personal", slug: "personal" });

let root: Root;
let copied: string[];
let people = 0;
let person: string;
/** Set before leaving, so the texts of one test never reach the next. */
let scope: WorkspaceScope;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  copied = [];
  vi.spyOn(navigator.clipboard, "writeText").mockImplementation(async (text) => {
    copied.push(text);
  });
  people += 1;
  person = `alex${people}`;
  scope = enter([work, home]);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await stopTest();
  await act(async () => root.unmount());
  signOutLocally(true);
  localStorage.clear();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The person learns which workspaces they have, and opens the first. */
function enter(workspaces: Workspace[]): WorkspaceScope {
  hearMe(meOf(person, workspaces));
  return openScope(`user:${person}`, "w1");
}

let change: (page: ReactNode) => void;

function Page({ first }: { first: ReactNode }) {
  const [page, setPage] = useState(first);
  change = setPage;
  return page;
}

/** Waits until the page is where it is going. */
const arrived = () => until(() => expect(currentRouter?.state.status).toBe("idle"));
let currentRouter: { state: { status: string } } | undefined;

async function show(children: ReactNode, me: Me = meOf(person, [home])) {
  step();
  hearMe(me);
  const rootRoute = createRootRoute({ component: () => <Page first={children} /> });
  const paths = ["/", "/$workspaceSlug"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(paths),
    history: createMemoryHistory({ initialEntries: ["/northstar"] }),
  });
  await act(async () => {
    root.render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <RouterProvider router={router} />
          </ToastProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
  });
  currentRouter = router;
  await arrived();
  return router;
}

const lost = (reason: "removed" | "archived" = "removed", me = meOf(person, [home])) => (
  <LostWorkspace scope={scope} workspace={work} reason={reason} me={me} />
);

/** A page with a field in it; the workspace is lost while it is on screen, as in the app. */
const pageWith = (label: string, text: string, isLost: boolean) =>
  inWorkspace(
    <>
      <Typing label={label} text={text} />
      {isLost && lost()}
    </>,
  );

async function loseWith(label: string, text: string) {
  await show(pageWith(label, text, false), meOf(person, [work, home]));
  hearMe(meOf(person, [home]));
  await act(async () => change(pageWith(label, text, true)));
  await arrived();
}

const dialog = () => document.querySelector("[role=dialog]");
async function click(name: string) {
  const find = () =>
    [...document.querySelectorAll("button")].find(
      (button) => (button.getAttribute("aria-label") ?? button.textContent) === name,
    );
  await until(() => expect(find(), `${name} in ${document.body.textContent}`).toBeDefined());
  await act(async () => find()?.click());
  await arrived();
}

function Typing({ text, label = "Stage name" }: { text: string; label?: string }) {
  useTypedText(label, text);
  return null;
}

const inWorkspace = (children: ReactNode) => (
  <WorkspaceProvider workspace={work} scope={scope}>
    {children}
  </WorkspaceProvider>
);

test("leaves at once and says why when nothing was unsaved", async () => {
  const router = await show(lost());
  expect(dialog()).toBeNull();
  expect(document.body.textContent).toContain("You were removed from Northstar Labs");
  expect(router.state.location.pathname).toBe("/personal");
});

test("goes to the start when no other workspace is left, and names an archived one", async () => {
  const me = meOf(person, [{ ...work, archivedAt: "2026-02-01T00:00:00.000Z" }]);
  const router = await show(lost("archived", me), me);
  expect(document.body.textContent).toContain("Northstar Labs was archived");
  expect(router.state.location.pathname).toBe("/");
});

test("shows every unsaved text to copy, and clears them only as the person goes on", async () => {
  writeDraft(draftKeyIn(scope, "t1:comment"), "Checked the logs");
  writeDraft(draftKeyIn(scope, "quick-add:home"), "Buy milk");
  const router = await show(lost());
  expect(dialog()?.textContent).toContain("You no longer have access to Northstar Labs");
  expect(router.state.location.pathname).toBe("/northstar");

  await click("Copy Quick add");
  await click("Copy all");
  expect(copied).toEqual(["Buy milk", "Comment\nChecked the logs\n\nQuick add\nBuy milk"]);
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(dialog()).not.toBeNull();
  expect(unsavedTexts(scope.key)).toHaveLength(2);

  await click("Go to Personal");
  expect(router.state.location.pathname).toBe("/personal");
  expect(unsavedTexts(scope.key)).toEqual([]);
});

test("asks nothing after leaving on purpose, which came with a warning", async () => {
  writeDraft(draftKeyIn(scope, "t1:comment"), "Checked the logs");
  scope.leaving = "left";
  await show(lost());
  expect(dialog()).toBeNull();
  expect(document.body.textContent).toContain("Left Northstar Labs");
  expect(unsavedTexts(scope.key)).toEqual([]);
});

test("counts and keeps what is only in an open field, also over a reload", async () => {
  await show(pageWith("Stage name", "Waiting for review", false), meOf(person, [work, home]));
  expect(unsavedTexts(scope.key).map(({ label, text }) => [label, text])).toEqual([
    ["Stage name", "Waiting for review"],
  ]);
  expect(hasUnsavedText()).toBe(true);

  hearMe(meOf(person, [home]));
  await act(async () => change(pageWith("Stage name", "Waiting for review", true)));
  expect(dialog()?.querySelectorAll("li")).toHaveLength(1);
  expect(dialog()?.textContent).toContain("Waiting for review");

  // The page is closed without a choice; what is stored is all that is left.
  await act(async () => root.render(null));
  rememberNames(`user:${person}`, [work, home]);
  const [left] = leftBehindTexts(`user:${person}`, [home]);
  expect(left).toMatchObject({ name: "Northstar Labs", texts: [{ text: "Waiting for review" }] });
  await show(<LeftBehindTexts account={`user:${person}`} me={meOf(person, [home])} />);
  expect(dialog()?.textContent).toContain("Waiting for review");
  await click("Continue");
  expect(dialog()).toBeNull();
  expect(unsavedTexts(scope.key)).toEqual([]);
});

test("no longer counts a field that is closed or back to what it was", async () => {
  await show(inWorkspace(<Typing text="New name" />), meOf(person, [work]));
  expect(hasUnsavedText()).toBe(true);
  await show(inWorkspace(<Typing text="" />), meOf(person, [work]));
  expect(hasUnsavedText()).toBe(false);
});

/** Loses the workspace with two texts, closes the page without a choice, and gets back in. */
async function comeBack() {
  writeDraft(draftKeyIn(scope, "t1:comment"), "Checked the logs");
  await loseWith("Option: size", "Large");
  await act(async () => root.render(null));
  scope = enter([work, home]);
}

const returned = () => show(<ReturnedTexts scope={scope.key} name={work.name} />, meOf(person, [work, home]));

test("offers left texts again to somebody who is back, until they are dismissed", async () => {
  await comeBack();
  await returned();
  expect(dialog()?.textContent).toContain("Your unsaved text in Northstar Labs");
  expect([...(dialog()?.querySelectorAll("li") ?? [])].map((item) => item.textContent)).toEqual([
    "CommentCopyChecked the logs",
    "Option: sizeCopyLarge",
  ]);
  await act(async () => root.render(null));
  await returned();
  expect(dialog()).not.toBeNull();

  await click("Done");
  expect(dialog()).toBeNull();
  // The comment is still in its field; the other had only been on screen.
  expect(unsavedTexts(scope.key).map(({ text }) => text)).toEqual(["Checked the logs"]);
  await act(async () => root.render(null));
  await returned();
  expect(dialog()).toBeNull();
});

test("does not offer a copied text again, but the others", async () => {
  await comeBack();
  await returned();
  await click("Copy Option: size");
  expect(copied).toEqual(["Large"]);
  await act(async () => root.render(null));
  await returned();
  expect(dialog()?.querySelectorAll("li")).toHaveLength(1);
  expect(dialog()?.textContent).toContain("Checked the logs");
  await click("Copy Comment");
  await act(async () => root.render(null));
  await returned();
  expect(dialog()).toBeNull();
  expect(unsavedTexts(scope.key).map(({ text }) => text)).toEqual(["Checked the logs"]);
});

test("does not offer texts somebody saw and left behind on purpose, nor what they type there later", async () => {
  await comeBack();
  forgetTexts(scope.key);
  expect(JSON.stringify(localStorage)).not.toContain("left-behind");
  // The same field again: this one was never left behind.
  writeDraft(draftKeyIn(scope, "t1:comment"), "A new comment");
  await returned();
  expect(dialog()).toBeNull();
});

test("offers only what was left behind, not what was typed since", async () => {
  await comeBack();
  writeDraft(draftKeyIn(scope, "t2:comment"), "Typed after coming back");
  await returned();
  expect(dialog()?.querySelectorAll("li")).toHaveLength(2);
  expect(dialog()?.textContent).not.toContain("Typed after");
});

test("counts a board's name and description only once they are changed", async () => {
  const board = { id: "b1", key: "WEB", name: "Website", description: "Our site" } as Board;
  await show(inWorkspace(<EditBoardDialog board={board} onClose={() => {}} />), meOf(person, [work]));
  expect(hasUnsavedText()).toBe(false);
  const field = document.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "Our new site");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(unsavedTexts(scope.key).map(({ label, text }) => [label, text])).toEqual([
    ["Board description", "Our new site"],
  ]);
});

test("keeps names and offers from the next person in this browser", async () => {
  rememberNames(`user:${person}`, [work, home]);
  await comeBack();
  // An expired session is still the same person's, who may have text there to be named.
  signOutLocally();
  expect(JSON.stringify(localStorage)).toContain("Northstar");
  expect(JSON.stringify(localStorage)).toContain("left-behind");
  hearMe(meOf("blair", [home]));
  rememberNames("user:blair", [home]);
  expect(JSON.stringify(localStorage)).not.toMatch(/Northstar|left-behind/);
  expect(JSON.stringify(localStorage)).toContain("Personal");
  signOutLocally(true);
  expect(JSON.stringify(localStorage)).not.toContain("Personal");
});

let sender: ReturnType<typeof useDraftSender> | undefined;

function Composer() {
  sender = useDraftSender("t1:comment");
  return null;
}

test("lets a comment be sent again that was on its way when the workspace was lost", async () => {
  const composer = () => (
    <WorkspaceProvider workspace={work} scope={scope}>
      <Composer />
    </WorkspaceProvider>
  );
  await show(composer(), meOf(person, [work, home]));
  await act(async () => sender?.setValue("Checked the logs"));
  await act(async () => void sender?.beginSend("Checked the logs"));
  expect(sender).toMatchObject({ value: null, sending: true });

  await act(async () => root.render(null));
  hearMe(meOf(person, [home]));
  scope = enter([work, home]);
  await show(composer(), meOf(person, [work, home]));
  expect(sender).toMatchObject({ value: "Checked the logs", sending: false });
});
