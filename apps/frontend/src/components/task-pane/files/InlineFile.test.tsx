// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { stopTest, test, until } from "../../../testingSteps";

const ID = "0f8fad5b-d9cb-469f-a165-708677289501";
const picture = { id: ID, name: "a.png", contentType: "image/png", size: 5, width: 9, height: 9 };

let asked: number;
/** What the server says about the file: here, gone, or out of order. */
let answer: 200 | 404 | 500;
let workspaceId: string;
let root: Root | undefined;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("BroadcastChannel", undefined);
  asked = 0;
  answer = 200;
  workspaceId = "w1";
  vi.stubGlobal("fetch", async (url: string) => {
    if (!url.includes("/files/")) return await new Promise<Response>(() => {});
    asked += 1;
    if (answer === 200) return Response.json({ ...picture, hasPreview: true, workspaceId });
    return Response.json({ error: { code: "x", message: "No" } }, { status: answer });
  });
});
afterEach(async () => {
  await stopTest();
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(files = { enabled: true, maxBytes: null, canOpen: true }) {
  vi.resetModules();
  const { WorkspaceProvider } = await import("../../../lib/workspace");
  const { hearMe, meOf, openWorkspaceFor, workspaceOf } = await import("../../../testing");
  const { InlineFile } = await import("./InlineFile");
  const workspace = workspaceOf("w1");
  const scope = openWorkspaceFor("ann", workspace);
  hearMe({ ...meOf("ann", [workspace]), files });
  const show = async () => {
    await act(async () => root?.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    await act(async () =>
      root?.render(
        <WorkspaceProvider workspace={workspace} scope={scope}>
          <InlineFile id={ID} name="a.png" isPicture isAlone />
        </WorkspaceProvider>,
      ),
    );
  };
  await show();
  return { show };
}
const shows = (name: string) =>
  until(() => expect(document.querySelector(`.tb-file-${name}`)).not.toBeNull());

test("says that a file is gone when its picture no longer loads", async () => {
  await open();
  await shows("image");
  answer = 404;
  await act(async () => {
    document.querySelector("img")?.dispatchEvent(new Event("error"));
  });
  await shows("gone");
  expect(asked).toBe(2);
});

test("asks again later about a file that was missing, and not each time it is shown", async () => {
  answer = 404;
  const { show } = await open();
  await shows("gone");
  await show();
  await shows("gone");
  expect(asked).toBe(1);
  answer = 200;
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
  await show();
  await shows("image");
  expect(asked).toBe(2);
});

test("asks again when the question failed", async () => {
  answer = 500;
  const { show } = await open();
  await shows("link");
  answer = 200;
  await show();
  await shows("image");
});

test("shows a file of another workspace as removed, under the name the text gives it", async () => {
  workspaceId = "w2";
  await open();
  await shows("gone");
  expect(document.body.textContent).toBe("File removed · a.png");
  expect(document.querySelector("img, a")).toBeNull();
});

test("asks for nothing and leads nowhere when no file can be read", async () => {
  await open({ enabled: false, maxBytes: null, canOpen: false });
  await shows("gone");
  expect(document.body.textContent).toBe("Files are turned off · a.png");
  expect([asked, document.querySelector("img, a")]).toEqual([0, null]);
});
