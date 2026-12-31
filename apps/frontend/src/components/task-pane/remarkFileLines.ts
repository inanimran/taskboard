type MdastNode = {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: { hProperties?: Record<string, string> };
};

/** Marks links that have a line to themselves, where a file is shown as a card and not as a word. */
export function remarkFileLines() {
  const mark = (parent: MdastNode): void => {
    const children = parent.children ?? [];
    children.forEach((node, index) => {
      if (node.type !== "link") {
        mark(node);
        return;
      }
      const [before, after] = [children[index - 1], children[index + 1]];
      const startsLine = !before || before.type === "break" || /(?:^|\n)\s*$/.test(before.value ?? "-");
      const endsLine = !after || after.type === "break" || /^\s*(?:\n|$)/.test(after.value ?? "-");
      if (parent.type === "paragraph" && startsLine && endsLine) {
        node.data = { hProperties: { dataFileAlone: "true" } };
      }
    });
  };
  return mark;
}
