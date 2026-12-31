// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { droppedFiles, fileIdOf, filesToPaste, sizeText } from "./files";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const HERE = "https://tasks.example";

it("takes only this server's own file addresses for files", () => {
  expect(fileIdOf(`/api/v1/files/${ID}`, HERE)).toBe(ID);
  expect(fileIdOf(`${HERE}/api/v1/files/${ID.toUpperCase()}`, HERE)).toBe(ID);
  for (const other of [
    `https://evil.example/api/v1/files/${ID}`,
    `//evil.example/api/v1/files/${ID}`,
    `${HERE}.evil.example/api/v1/files/${ID}`,
    `/api/v1/files/${ID}/../../auth/logout`,
    `/api/v1/files/${ID}?download=true`,
    "/api/v1/files/1",
    `/x/api/v1/files/${ID}`,
  ]) {
    expect(fileIdOf(other, HERE), other).toBeNull();
  }
});

it("pastes text when there is any, and files otherwise", () => {
  const image = new File(["x"], "image.png", { type: "image/png" });
  const pasted = (text: string, html = "", files = [image]) =>
    filesToPaste({
      files: files as unknown as FileList,
      getData: (type) => (type === "text/plain" ? text : type === "text/html" ? html : ""),
    }).length;
  expect(pasted("")).toBe(1);
  expect(pasted("a\tb")).toBe(0);
  expect(pasted(" \n")).toBe(1);
  expect(pasted("", "<img src='x.png'>")).toBe(1);
  expect(pasted("", "<p>Words</p><img src='x.png'>")).toBe(0);
  // A copied file brings its name along.
  expect(pasted("/home/me/image.png")).toBe(1);
  expect(pasted("see image.png")).toBe(0);
  expect(pasted("a", "", [])).toBe(0);
});

it("tells folders from files", () => {
  const file = new File(["x"], "a.txt");
  const item = (isDirectory: boolean, name: string) => ({
    kind: "file",
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ isDirectory, name }),
  });
  const items = [item(true, "Photos"), item(false, "a.txt"), { kind: "string" }];
  expect(droppedFiles({ items } as unknown as DataTransfer)).toEqual({ files: [file], folders: ["Photos"] });
});

it("writes sizes in the unit that reads best", () => {
  expect([5, 2048, 1024 * 1024 - 1, 1.44 * 1024 ** 2, 25 * 1024 ** 2].map(sizeText)).toEqual([
    "5 B",
    "2 KB",
    "1 MB",
    "1.4 MB",
    "25 MB",
  ]);
});
