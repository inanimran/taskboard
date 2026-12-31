import { expect, it } from "vitest";
import { anchorAt, findAnchor, withLink, withLinkAtEnd } from "./linkPlace";

const LINK = "![a](/api/v1/files/1)";
/** `|` is where the upload was started; `now` is the text when it is done. */
const put = (marked: string, now?: string) => {
  const text = marked.replace("|", "");
  return withLink(now ?? text, anchorAt(text, marked.indexOf("|")), LINK);
};

it("gives a link a line of its own under the one the upload was started on", () => {
  expect(put("|")).toBe(LINK);
  expect(put("Fir|st\nLast")).toBe(`First\n${LINK}\nLast`);
  expect(put("First\n|\nLast")).toBe(`First\n${LINK}\nLast`);
  expect(put("Fir|st\r\nLast")).toBe(`First\r\n${LINK}\r\nLast`);
});

it("keeps code, tables and headings whole", () => {
  expect(put("```\nco|de\n```\nend")).toBe(`\`\`\`\ncode\n\`\`\`\n\n${LINK}\nend`);
  expect(put("text\n```\nnever |ends")).toBe(`text\n${LINK}\n\n\`\`\`\nnever ends`);
  expect(withLink("| a |\n| - |\n| 1 |\n\nend", { at: 2, before: "| ", after: "a |" }, LINK)).toBe(
    `| a |\n| - |\n| 1 |\n\n${LINK}\n\nend`,
  );
  expect(put("Tex|t\n---")).toBe(`Text\n${LINK}\n\n---`);
});

it("finds the place again in a text that others changed meanwhile", () => {
  expect(put("One\nTwo|\nThree", "New line\nOne\nTwo\nThree")).toBe(`New line\nOne\nTwo\n${LINK}\nThree`);
  expect(put("One\nTwo|\nThree", "One\nTwo\nThree and more")).toBe(`One\nTwo\n${LINK}\nThree and more`);
  // Of two places that look alike, the nearer one.
  const twice = "same\n\nsame\n\nsame";
  expect(findAnchor(`x${twice}`, { at: 10, before: "same", after: "" })).toBe(11);
  expect(put("Gone|", "Something else")).toBe(`Something else\n${LINK}`);
});

it("ends a comment with its links, one to a line", () => {
  expect(withLinkAtEnd("", LINK)).toBe(LINK);
  expect(withLinkAtEnd("Look\n\n", LINK)).toBe(`Look\n${LINK}`);
});
