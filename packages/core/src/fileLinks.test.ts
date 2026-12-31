import { expect, it } from "vitest";
import { findFileLinks, markdownLinkOf } from "./fileLinks";

const id = "0f8fad5b-d9cb-469f-a165-70867728950e";

it("writes any name so that it stays the name of the link", () => {
  const link = markdownLinkOf({ id, name: "a](x) [b] \\ *c* _d_ `e` <f> ~~g~~ &amp;.png", hasPreview: true });
  expect(link).toBe(
    `![a\\](x) \\[b\\] \\\\ \\*c\\* \\_d\\_ \\\`e\\\` \\<f\\> \\~\\~g\\~\\~ \\&amp;.png](/api/v1/files/${id})`,
  );
  expect(findFileLinks(link)).toEqual([id]);
});
