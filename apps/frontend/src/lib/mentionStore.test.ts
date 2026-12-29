import { expect, it } from "vitest";
import { openScope } from "../api/scope";
import { hearMe, meOf, workspaceOf } from "../testing";
import { getPickedMentions, rememberMention } from "./mentionStore";

it("keeps picked mentions in the workspace they were picked in, where the same key is another task", () => {
  hearMe(meOf("alex", [workspaceOf("w1"), workspaceOf("w2")]));
  const [work, home] = [openScope("user:alex", "w1"), openScope("user:alex", "w2")];
  const pick = (id: string) => ({
    text: "WEB-1",
    id,
    identifier: "WEB-1",
    title: `Task ${id}`,
    status: "open" as const,
    stageId: "s1",
    boardId: "b1",
    deleted: false,
  });
  rememberMention(work.qc, pick("work-task"));
  expect(getPickedMentions(home.qc).size).toBe(0);
  rememberMention(home.qc, pick("home-task"));
  expect(getPickedMentions(work.qc).get("WEB-1")?.id).toBe("work-task");
  expect(getPickedMentions(home.qc).get("WEB-1")?.id).toBe("home-task");
});
