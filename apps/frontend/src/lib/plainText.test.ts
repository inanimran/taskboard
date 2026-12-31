import { markdownLinkOf } from "@taskboard/core/browser";
import { expect, it } from "vitest";
import { plainText } from "./plainText";

it("shows the name of a file in place of its link", () => {
  const link = markdownLinkOf({
    id: "0f8fad5b-d9cb-469f-a165-70867728950e",
    name: "a [b] (c)&d.png",
    hasPreview: true,
  });
  expect(plainText(`Look:\n${link}`)).toBe("Look: a [b] (c)&d.png");
});
