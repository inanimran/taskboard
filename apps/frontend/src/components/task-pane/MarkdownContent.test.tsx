import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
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
