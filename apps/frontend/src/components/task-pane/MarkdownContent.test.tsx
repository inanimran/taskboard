import type { TaskFile } from "@taskboard/client";
import { markdownLinkOf } from "@taskboard/core/browser";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { WorkspaceProvider } from "../../lib/workspace";
import { openWorkspaceFor, workspaceOf } from "../../testing";
import { MarkdownContent } from "./MarkdownContent";

it("renders a refused link as plain text instead of an empty anchor", () => {
  const html = renderToStaticMarkup(
    <MarkdownContent
      value={
        "[bad](//evil.example) [js](javascript:alert(1)) and [good](https://example.com)\n\n![img](//evil.example/pic.png)"
      }
    />,
  );
  expect(html).not.toContain('href=""');
  expect(html).toContain("bad");
  expect(html).toContain("js");
  expect(html).not.toMatch(/<a[^>]+>(bad|js)<\/a>/);
  expect(html).toMatch(/<a[^>]+href="https:\/\/example\.com"[^>]*>good<\/a>/);
  expect(html).not.toContain("<img");
  expect(html).toContain("[Image: img]");
});

it("shows only this server's own files as files, as a card where they stand alone", () => {
  const file: TaskFile = {
    id: "0f8fad5b-d9cb-469f-a165-70867728950e",
    name: "plan <b>.pdf",
    contentType: "application/pdf",
    size: 2048,
    width: null,
    height: null,
    hasPreview: false,
    createdBy: null,
    createdByUserId: null,
    createdAt: "",
  };
  const workspace = workspaceOf("w1");
  const render = (value: string) =>
    renderToStaticMarkup(
      <WorkspaceProvider workspace={workspace} scope={openWorkspaceFor("ann", workspace)}>
        <MarkdownContent value={value} files={[file]} />
      </WorkspaceProvider>,
    );
  const link = markdownLinkOf(file);
  const alone = render(`Look:\n${link}`);
  expect(alone).toContain("tb-file-card");
  expect(alone).toContain("plan &lt;b&gt;.pdf");
  expect(render(`See ${link} first`)).not.toContain("tb-file-card");
  expect(render(link.replace("](", "](https://evil.example"))).not.toContain("download");
});
