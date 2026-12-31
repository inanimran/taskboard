import type { AgentChangeEntry } from "@taskboard/client";
import { expect, it } from "vitest";
import { describeEntry } from "./agentSentences";

it("words an entry like the History in the task pane", () => {
  const entry = {
    task: { title: "Navigation", boardName: "Website", deleted: false },
    changes: {
      created: false,
      fields: [
        { field: "property", label: "Effort", from: 5, to: 8 },
        { field: "stage", label: "Stage", from: { id: "a", name: "Doing" }, to: { id: "b", name: "Review" } },
        {
          field: "priority",
          label: "Priority",
          from: "none",
          to: "high",
          subtask: { id: "s", title: "Menu" },
        },
        { field: "attachment", label: "Attachment", from: null, to: { id: "f", name: "plan.pdf" } },
        { field: "attachment", label: "Attachment", from: null, to: { id: "h", name: "photo.png" } },
        { field: "attachment", label: "Attachment", from: { id: "g", name: "old.pdf" }, to: null },
      ],
      notes: { from: "one", to: "two" },
      subtasks: { completed: ["Prototype"], reopened: [] },
      comments: { count: 2, lastAgentComment: "Done" },
    },
  } as unknown as AgentChangeEntry;
  const text = describeEntry(entry, "UTC").map((phrase) =>
    phrase.map((part) => (typeof part === "string" ? part : part.strong)).join(""),
  );
  expect(text).toEqual([
    "changed Effort from 5 to 8",
    "moved this from Doing to Review",
    "set Priority to High in Menu",
    "attached plan.pdf and photo.png",
    "removed old.pdf",
    "completed Prototype",
    "edited the description",
    "commented 2 times",
  ]);
});
