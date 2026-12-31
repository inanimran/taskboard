import type { TaskActivityEntry, TaskComment } from "@taskboard/client";
import { expect, it } from "vitest";
import {
  buildHistory,
  describeChange,
  type HistoryNames,
  joinFiles,
  mentionPreposition,
  notesRestoreAction,
  summarizeEvents,
} from "./history";

const names: HistoryNames = {
  stage: (id) => ({ s1: "Doing", s2: "Review" })[id],
  board: () => undefined,
  label: (id) => ({ l1: "design", l2: "bug" })[id],
  task: () => undefined,
  user: (id) => ({ u1: "alice", u2: "bob" })[id],
  tz: "UTC",
};
let n = 0;
const entry = (
  at: string,
  action: string,
  details: Record<string, unknown> | null,
  actor = "token:Claude",
  userId: string | null = null,
) => ({ id: `a${n++}`, at: `2026-12-22T${at}.000Z`, action, details, actor, userId }) as TaskActivityEntry;
const effort = (at: string, from: number, to: number, actor?: string, userId?: string) =>
  entry(at, "task.updated", { changes: { properties: { Effort: { from, to } } } }, actor, userId);
const comment = (at: string) =>
  ({ id: `c${n++}`, createdAt: `2026-12-22T${at}.000Z`, body: "hi" }) as TaskComment;

/** Every history line as text. `entries` oldest first, for reading. */
const lines = (entries: TaskActivityEntry[], comments: TaskComment[] = [], hasEarlier = false) =>
  buildHistory([...entries].reverse(), comments, hasEarlier).map((item) =>
    item.kind === "comment"
      ? "comment"
      : item.kind === "mention"
        ? `${item.actor}: mentioned in ${item.sourceKind} on ${item.identifier}`
        : `${item.actor}: ${joinFiles(item.changes)
            .map((change) =>
              describeChange(change, names)
                .map((part) => (typeof part === "string" ? part : part.strong))
                .join(""),
            )
            .join(", ")}`,
  );

it("says what changed, from what to what", () => {
  // The year is only shown for dates outside the current one.
  const due = `${new Date().getFullYear()}-12-24`;
  expect(
    lines([
      effort("08:00:00", 5, 8),
      entry(
        "09:00:00",
        "task.moved",
        { changes: { stageId: { from: "s1", to: "s2" }, position: {} } },
        "alex",
      ),
      entry("10:00:00", "task.labels_set", { from: ["l1"], to: ["l2"] }),
      entry("11:00:00", "task.updated", { changes: { dueAt: { from: null, to: due } } }),
    ]),
  ).toEqual([
    "token:Claude: changed Effort from 5 to 8",
    "alex: moved this from Doing to Review",
    "token:Claude: added the label bug and removed the label design",
    "token:Claude: set Due to Dec 24",
  ]);
});

it("still reads well when a name is unknown, and takes names the server resolved", () => {
  expect(
    lines([
      entry("08:00:00", "task.moved", { changes: { stageId: { from: "gone", to: "gone too" } } }),
      entry("08:30:00", "task.moved", {
        changes: { stageId: { from: "x", to: "y", fromName: "Old", toName: "Older" } },
      }),
      entry("09:00:00", "task.labels_set", { from: [], to: ["l1", "gone"] }),
      entry("10:00:00", "task.depends_on_set", {
        from: [],
        to: ["t1"],
        fromTasks: [],
        toTasks: [{ id: "t1", identifier: "WEB-3", title: "Design" }],
      }),
      entry("11:00:00", "task.depends_on_set", { from: ["t1"], to: [] }),
    ]),
  ).toEqual([
    "token:Claude: moved this to another stage",
    "token:Claude: moved this from Old to Older",
    "token:Claude: added 2 labels",
    "token:Claude: added the dependency on WEB-3",
    "token:Claude: removed a dependency",
  ]);
});

it("reads a run of changes by one actor as one, without what was undone in it", () => {
  expect(
    lines(
      [
        entry("08:00:00", "task.labels_set", { from: [], to: ["l1"] }, "alex"),
        entry("08:00:00", "task.created", { title: "New" }, "alex"),
        effort("08:01:00", 5, 6),
        entry("08:02:00", "task.completed", null),
        effort("08:03:00", 6, 8),
        entry("08:04:00", "task.reopened", null),
        effort("08:20:00", 8, 9),
        effort("08:21:00", 9, 10),
      ],
      [comment("08:20:30")],
    ),
  ).toEqual([
    "alex: created this",
    "token:Claude: changed Effort from 5 to 8",
    "token:Claude: changed Effort from 8 to 9",
    "comment",
    "token:Claude: changed Effort from 9 to 10",
  ]);
});

it("does not group changes or mentions by different accounts that share a label", () => {
  expect(
    lines([
      effort("08:00:00", 1, 2, "alex", "u1"),
      effort("08:01:00", 2, 3, "alex", "u2"),
      entry("08:02:00", "task.completed", null, "alex", "u1"),
    ]),
  ).toEqual(["alex: changed Effort from 1 to 2", "alex: changed Effort from 2 to 3", "alex: completed this"]);
  const items = buildHistory(
    [
      entry("09:00:02", "task.mentioned", mentionDetails("c2", "comment"), "alex", "u2"),
      entry("09:00:01", "task.mentioned", mentionDetails("c1", "comment"), "alex", "u1"),
    ],
    [],
  );
  expect(items.map((item) => item.kind)).toEqual(["mention", "mention"]);
});

it("leaves out reorders, and comments older than the loaded changes", () => {
  const entries = [
    entry("08:00:00", "task.updated", { changes: { position: { from: 1, to: 2 } } }),
    effort("09:00:00", 1, 2),
  ];
  const comments = [comment("07:00:00"), comment("10:00:00")];
  expect(lines(entries, comments, true)).toEqual(["token:Claude: changed Effort from 1 to 2", "comment"]);
  expect(lines(entries, comments)).toHaveLength(3);
});

it("sums up a feed entry with the comments it wrote", () => {
  const say = (events: TaskActivityEntry[]) => {
    const { changes, comments } = summarizeEvents([...events].reverse());
    return [
      ...changes.map((change) =>
        describeChange(change, names)
          .map((part) => (typeof part === "string" ? part : part.strong))
          .join(""),
      ),
      ...comments.map((c) => `> ${c.body}`),
    ];
  };
  const written = (id: string, body: string, needsAnswer = false) =>
    entry("08:01:00", "task_comment.created", { commentId: id, body, needsAnswer });
  const deleted = (id: string) => entry("08:02:00", "task_comment.deleted", { commentId: id });
  const edited = (id: string, to: string) =>
    entry("08:02:00", "task_comment.updated", { commentId: id, changes: { body: { from: "", to } } });

  expect(say([effort("08:00:00", 5, 8), written("1", "First"), edited("1", "Better")])).toEqual([
    "changed Effort from 5 to 8",
    "commented",
    "> Better",
  ]);
  expect(say([written("1", "Which one?", true), edited("2", "Old")])).toEqual([
    "edited a comment",
    "asked a question",
    "> Which one?",
    "> Old",
  ]);
  expect(say([written("1", "Oops"), deleted("1")])).toEqual(["changed this and changed it back"]);
  expect(say([deleted("1")])).toEqual(["deleted a comment"]);
});

it("keeps mention entries as separate timeline items", () => {
  const items = buildHistory(
    [
      entry(
        "09:00:00",
        "task.mentioned",
        {
          sourceTaskId: "t1",
          sourceKind: "comment",
          commentId: "c9",
          text: "web-1",
          sourceTask: {
            id: "t1",
            identifier: "WEB-1",
            title: "Rewrite homepage",
            status: "open",
            stageId: "s1",
            boardId: "b1",
            deleted: false,
          },
          sourceIdentifier: "WEB-1",
          sourceTitle: "Rewrite homepage",
          sourceDeleted: false,
        },
        "alex",
      ),
      effort("08:59:00", 1, 2, "alex"),
    ],
    [],
  );
  expect(items).toHaveLength(2);
  expect(items[0]?.kind).toBe("changes");
  expect(items[1]).toMatchObject({
    kind: "mention",
    actor: "alex",
    sourceKind: "comment",
    commentId: "c9",
    identifier: "WEB-1",
    title: "Rewrite homepage",
    sourceTaskDeleted: false,
    sourceDeleted: false,
    group: { description: false, comments: 1 },
  });
});

const mentionDetails = (
  commentId: string | null,
  sourceKind: "description" | "comment",
  extra: Record<string, unknown> = {},
) => ({
  sourceTaskId: "s1",
  sourceKind,
  commentId,
  text: "web-1",
  sourceTask: {
    id: "s1",
    identifier: "WEB-1",
    title: "Fix broken footer links",
    status: "open",
    stageId: "s1",
    boardId: "b1",
    deleted: false,
  },
  sourceIdentifier: "WEB-1",
  sourceTitle: "Fix broken footer links",
  sourceDeleted: false,
  ...extra,
});

it("folds consecutive mentions by one actor from one source task, opening the newest", () => {
  const items = buildHistory(
    [
      entry("09:00:03", "task.mentioned", mentionDetails("c3", "comment"), "alex"),
      entry("09:00:02", "task.mentioned", mentionDetails("c2", "comment"), "alex"),
      entry("09:00:01", "task.mentioned", mentionDetails("c1", "comment"), "alex"),
      entry("09:00:00", "task.mentioned", mentionDetails(null, "description"), "alex"),
    ],
    [],
  );
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    kind: "mention",
    actor: "alex",
    at: "2026-12-22T09:00:03.000Z",
    sourceKind: "comment",
    commentId: "c3",
    group: { description: true, comments: 3 },
  });
  if (items[0]?.kind === "mention") {
    expect(mentionPreposition(items[0])).toBe("in the description and 3 comments of ");
  }

  const comments = buildHistory(
    [
      entry("09:00:02", "task.mentioned", mentionDetails("c2", "comment"), "alex"),
      entry("09:00:01", "task.mentioned", mentionDetails("c1", "comment"), "alex"),
      effort("09:00:00", 1, 2, "alex"),
    ],
    [],
  );
  expect(comments.map((item) => item.kind)).toEqual(["changes", "mention"]);
  const line = comments[1];
  if (line?.kind === "mention") expect(mentionPreposition(line)).toBe("in 2 comments on ");
});

it("does not group mentions separated by another actor, source or change", () => {
  const items = buildHistory(
    [
      entry("09:00:04", "task.mentioned", mentionDetails("c4", "comment"), "alex"),
      effort("09:00:03", 1, 2, "alex"),
      entry("09:00:02", "task.mentioned", mentionDetails("c2", "comment"), "alex"),
      entry("09:00:01", "task.mentioned", mentionDetails("c1", "comment"), "sam"),
    ],
    [],
  );
  expect(items.map((item) => item.kind)).toEqual(["mention", "mention", "changes", "mention"]);
});

it("leaves out mention entries of deleted comments", () => {
  const items = buildHistory(
    [entry("09:00:00", "task.mentioned", mentionDetails("c9", "comment", { sourceDeleted: true }), "alex")],
    [],
  );
  expect(items).toEqual([]);
});

it("decides whether a description can be restored now, after asking, or not at all", () => {
  expect(notesRestoreAction("old", "new", "new")).toBe("write");
  expect(notesRestoreAction("old", "new", "later")).toBe("ask");
  expect(notesRestoreAction("old", "new", "old")).toBe("hidden");
  expect(notesRestoreAction("", "written", "written")).toBe("write");
  expect(notesRestoreAction(null, "written", "written")).toBe("write");
  expect(notesRestoreAction("old", null, null)).toBe("write");
  expect(notesRestoreAction(null, null, null)).toBe("hidden");
  expect(notesRestoreAction(undefined, "new", "new")).toBe("hidden");
  expect(notesRestoreAction("old", "new", null)).toBe("ask");
});

it("describes assignment changes with snapshotted or looked-up names", () => {
  const change = (at: string, from: unknown, to: unknown, extra: Record<string, unknown> = {}) =>
    entry(at, "task.updated", { changes: { assigneeId: { from, to, ...extra } } });
  expect(
    lines([
      change("08:00:00", null, "u1", { fromUser: null, toUser: { id: "u1", username: "alice" } }),
      change("08:10:00", "u1", "u2", {
        fromUser: { id: "u1", username: "alice" },
        toUser: { id: "u2", username: "bob" },
      }),
      change("08:20:00", "u1", null, { fromUser: { id: "u1", username: "alice" }, toUser: null }),
    ]),
  ).toEqual([
    "token:Claude: assigned this to alice",
    "token:Claude: reassigned this from alice to bob",
    "token:Claude: unassigned alice",
  ]);
  expect(
    lines([
      change("08:00:00", null, "u1"),
      change("08:10:00", "u1", "u2"),
      change("08:20:00", "u2", null),
      change("08:30:00", "u1", "u2", {
        fromUser: { id: "u1", username: "alice" },
        toUser: { id: "u2", username: "carol" },
      }),
    ]),
  ).toEqual([
    "token:Claude: assigned this to alice",
    "token:Claude: reassigned this from alice to bob",
    "token:Claude: unassigned bob",
    "token:Claude: reassigned this from alice to carol",
  ]);
  // An id that has no name.
  const gone = "d87c6d37-6d57-4143-9774-64b2bfd05ba7";
  expect(
    lines([
      change("08:00:00", gone, "u2", {
        fromUser: { id: gone, username: gone },
        toUser: { id: "u2", username: "carol" },
      }),
    ]),
  ).toEqual(["token:Claude: assigned this to carol"]);
});

it("names the files that were attached, removed and put back", () => {
  const file = (at: string, action: string, id: string, name: string) =>
    entry(at, `task.attachment_${action}`, { attachmentId: id, name });
  expect(
    lines([
      file("08:00:00", "added", "f1", "plan.pdf"),
      file("08:00:01", "added", "f2", "photo.png"),
      effort("08:00:02", 5, 8),
      file("08:00:03", "added", "f3", "notes.txt"),
      file("10:00:00", "removed", "f1", "plan.pdf"),
      file("12:00:00", "restored", "f1", "plan.pdf"),
    ]),
  ).toEqual([
    "token:Claude: attached plan.pdf, photo.png and notes.txt, changed Effort from 5 to 8",
    "token:Claude: removed plan.pdf",
    "token:Claude: restored plan.pdf",
  ]);
});
