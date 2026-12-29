import { createCtx, fireDueReminders, listAllWorkspaces } from "@taskboard/core";
import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp } from "./test-util";

describe("attention api", () => {
  it("serves missed reminders, needs-you questions, activity feed and agent prompt", async () => {
    const { db, app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string; key: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Attention", key: "ATT" }),
      ),
    );
    const task = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", {
          title: "Missed task",
          boardId: board.id,
          dueAt: "2099-01-05T10:00:00.000Z",
          remindOffset: 0,
        }),
      ),
    );

    const now = new Date("2099-01-05T10:05:00.000Z");
    const [workspace] = await listAllWorkspaces(db);
    if (!workspace) throw new Error("workspace missing");
    const systemCtx = createCtx({
      db,
      actor: "system",
      userId: null,
      role: null,
      now: () => now,
      tz: workspace.timezone,
      workspace,
    });
    expect((await fireDueReminders(systemCtx, now)).map((item) => item.task.id)).toEqual([task.id]);
    const homeWithReminder = await json<{ reminders: { id: string }[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(homeWithReminder.reminders.map((item) => item.id)).toEqual([task.id]);
    const confirm = await json<{ confirmed: string[] }>(
      await app.request(
        "/api/v1/workspaces/main/reminders/confirm",
        sessionInit(cookie, "POST", { ids: [task.id] }),
      ),
    );
    expect(confirm.confirmed).toEqual([task.id]);
    const homeAfterConfirm = await json<{ reminders: unknown[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(homeAfterConfirm.reminders).toEqual([]);

    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name: "helper" })),
    );
    const agentHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const question = await json<{ id: string; needsAnswer: boolean }>(
      await app.request(`/api/v1/workspaces/main/tasks/${task.identifier}/comments`, {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify({ body: "Which option?", needsAnswer: true }),
      }),
    );
    expect(question.needsAnswer).toBe(true);

    const homeWithQuestion = await json<{ needsYou: { comment: { id: string }; task: { id: string } }[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(homeWithQuestion.needsYou.map((item) => item.comment.id)).toEqual([question.id]);
    expect(homeWithQuestion.needsYou[0]?.task.id).toBe(task.id);
    const filtered = await json<{ tasks: { id: string; needsYou: boolean }[] }>(
      await app.request("/api/v1/workspaces/main/tasks?needsYou=true", { headers: { Cookie: cookie } }),
    );
    expect(filtered.tasks.map((item) => item.id)).toEqual([task.id]);
    expect(filtered.tasks[0]?.needsYou).toBe(true);

    const dismissed = await json<{ dismissedAt: string | null }>(
      await app.request(
        `/api/v1/workspaces/main/comments/${question.id}/dismiss`,
        sessionInit(cookie, "POST", {}),
      ),
    );
    expect(dismissed.dismissedAt).toBeTruthy();
    const homeAfterDismiss = await json<{ needsYou: unknown[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(homeAfterDismiss.needsYou).toEqual([]);
    const undone = await json<{ dismissedAt: string | null }>(
      await app.request(
        `/api/v1/workspaces/main/comments/${question.id}/undismiss`,
        sessionInit(cookie, "POST", {}),
      ),
    );
    expect(undone.dismissedAt).toBeNull();

    const prompt = await json<{ prompt: string }>(
      await app.request(`/api/v1/workspaces/main/tasks/${task.identifier}/agent-prompt`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(prompt.prompt).toContain(`Task: ${task.identifier} — Missed task`);
    expect(prompt.prompt).toContain("How to report back:");
    expect(prompt.prompt.toLowerCase()).not.toContain("taskboard");

    const feed = await json<{
      entries: {
        actorKind: string;
        task: { id: string; title: string | null };
        events: { action: string; details: { body?: string } | null }[];
      }[];
      unseen: { count: number; agentChanges: number; questions: number; reminders: number };
    }>(await app.request("/api/v1/workspaces/main/activity", { headers: { Cookie: cookie } }));
    expect(feed.entries.length).toBeGreaterThan(0);
    expect(
      feed.entries.flatMap((entry) => entry.events).some((e) => e.details?.body === "Which option?"),
    ).toBe(true);
    expect(feed.unseen.questions).toBeGreaterThanOrEqual(1);
    const agentOnly = await json<{ entries: { actorKind: string }[] }>(
      await app.request("/api/v1/workspaces/main/activity?actor=agents", { headers: { Cookie: cookie } }),
    );
    expect(agentOnly.entries.every((entry) => entry.actorKind === "agent")).toBe(true);

    await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      sessionInit(cookie, "POST", { body: "Option A." }),
    );
    const homeAfterAnswer = await json<{ needsYou: unknown[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(homeAfterAnswer.needsYou).toEqual([]);
  });
});
