import { createBoard, createTask, getAgentChanges, markAgentChangesSeen, updateTask } from "@taskboard/core";
import { createTestCtx } from "@taskboard/core/testing";
import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp } from "./test-util";

describe("agent changes api", () => {
  it("serves the net feed, card flags, seen marker and resolved activity over REST", async () => {
    const { app, login, events } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string; stages: { id: string; name: string }[] }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Feed" })),
    );
    const property = await json<{ id: string }>(
      await app.request(
        `/api/v1/workspaces/main/boards/${board.id}/properties`,
        sessionInit(cookie, "POST", { name: "Effort", type: "number" }),
      ),
    );
    const one = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "One", boardId: board.id, properties: { Effort: 5 } }),
      ),
    );
    const two = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Two", boardId: board.id }),
      ),
    );
    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name: "Claude" })),
    );
    const agentHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
    const patch = await app.request(`/api/v1/workspaces/main/tasks/${one.id}`, {
      method: "PATCH",
      headers: agentHeaders,
      body: JSON.stringify({ properties: { Effort: 8 } }),
    });
    expect(patch.status).toBe(200);
    const comment = await app.request(`/api/v1/workspaces/main/tasks/${one.id}/comments`, {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({ body: "Looks good" }),
    });
    expect(comment.status).toBe(201);

    const feedRes = await app.request("/api/v1/workspaces/main/agent-changes", {
      headers: { Cookie: cookie },
    });
    expect(feedRes.status).toBe(200);
    const feed = await json<{
      total: number;
      latestEventId: string | null;
      entries: {
        task: { id: string; identifier: string; deleted: boolean };
        agents: string[];
        lastChangeAt: string;
        changes: {
          fields: { field: string; label: string; from: unknown; to: unknown }[];
          comments: { count: number; lastAgentComment: string | null };
        };
      }[];
    }>(feedRes);
    expect(feed.total).toBe(1);
    const first = feed.entries[0];
    if (!first) throw new Error("entry missing");
    expect(first.task).toMatchObject({ id: one.id, identifier: one.identifier, deleted: false });
    expect(first.agents).toEqual(["Claude"]);
    expect(first.changes.fields).toContainEqual({
      field: "property",
      label: "Effort",
      from: 5,
      to: 8,
    });
    expect(first.changes.comments).toEqual({ count: 1, lastAgentComment: "Looks good" });

    const list = await json<{ tasks: { id: string; agentChanged: boolean }[] }>(
      await app.request(`/api/v1/workspaces/main/tasks?boardId=${board.id}&limit=50`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(Object.fromEntries(list.tasks.map((task) => [task.id, task.agentChanged]))).toMatchObject({
      [one.id]: true,
      [two.id]: false,
    });
    const home = await json<{ noDate: { id: string; agentChanged: boolean }[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(home.noDate.find((task) => task.id === one.id)?.agentChanged).toBe(true);
    const cards = await json<{ columns: { tasks: { id: string; agentChanged: boolean }[] }[] }>(
      await app.request(`/api/v1/workspaces/main/boards/${board.id}/cards`, { headers: { Cookie: cookie } }),
    );
    expect(
      cards.columns.flatMap((column) => column.tasks).find((task) => task.id === one.id)?.agentChanged,
    ).toBe(true);

    const settingEvents: unknown[] = [];
    const unsubscribe = events.subscribe((event) => {
      if (!("type" in event) && event.entity === "setting") settingEvents.push(event);
    });
    const updateTwo = await app.request(`/api/v1/workspaces/main/tasks/${two.id}`, {
      method: "PATCH",
      headers: agentHeaders,
      body: JSON.stringify({ priority: "high" }),
    });
    expect(updateTwo.status).toBe(200);
    const seenRes = await app.request(
      "/api/v1/workspaces/main/agent-changes/seen",
      sessionInit(cookie, "POST", { eventId: feed.latestEventId }),
    );
    expect(seenRes.status).toBe(200);
    const settings = await json<{ personal: { agentSeenAt: string | null } }>(seenRes);
    expect(settings.personal.agentSeenAt).toBe(first.lastChangeAt);
    expect(settingEvents).toHaveLength(1);
    const next = await json<{
      total: number;
      entries: { task: { id: string }; changes: { fields: unknown[] } }[];
    }>(await app.request("/api/v1/workspaces/main/agent-changes", { headers: { Cookie: cookie } }));
    expect(next.total).toBe(1);
    expect(next.entries[0]?.task.id).toBe(two.id);
    expect(next.entries[0]?.changes.fields).toContainEqual({
      field: "priority",
      label: "Priority",
      from: "none",
      to: "high",
    });
    unsubscribe();

    const deletedProperty = await app.request(
      `/api/v1/workspaces/main/properties/${property.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(deletedProperty.status).toBe(204);
    const activity = await json<
      { action: string; details: { changes?: { properties?: Record<string, unknown> } } | null }[]
    >(
      await app.request(`/api/v1/workspaces/main/activity?taskId=${one.id}&limit=50`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(
      activity.some(
        (entry) => JSON.stringify(entry.details?.changes?.properties?.Effort) === '{"from":5,"to":8}',
      ),
    ).toBe(true);
  });

  it("refuses tokens on owner-only routes and keeps sessions working", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Board" })),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Task", boardId: board.id }),
      ),
    );
    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name: "Agent" })),
    );
    const agentHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const questionRes = await app.request(`/api/v1/workspaces/main/tasks/${task.id}/comments`, {
      method: "POST",
      headers: agentHeaders,
      body: JSON.stringify({ body: "Question?", needsAnswer: true }),
    });
    expect(questionRes.status).toBe(201);
    const question = await json<{ id: string }>(questionRes);

    const routes = [
      [`/api/v1/workspaces/main/comments/${question.id}/dismiss`, {}],
      [`/api/v1/workspaces/main/comments/${question.id}/undismiss`, {}],
      ["/api/v1/workspaces/main/reminders/confirm", { ids: [task.id] }],
      ["/api/v1/workspaces/main/agent-changes/seen", { at: "2026-01-01T00:00:00.000Z" }],
    ] as const;
    for (const [path, body] of routes) {
      const refused = await app.request(path, {
        method: "POST",
        headers: agentHeaders,
        body: JSON.stringify(body),
      });
      expect(refused.status).toBe(403);
      const error = await json<{ error: { code: string; message: string } }>(refused);
      expect(error.error.code).toBe("forbidden");
      expect(error.error.message).toContain("browser session login");
    }

    const dismissed = await app.request(
      `/api/v1/workspaces/main/comments/${question.id}/dismiss`,
      sessionInit(cookie, "POST", {}),
    );
    expect(dismissed.status).toBe(200);
    expect((await json<{ dismissedAt: string | null }>(dismissed)).dismissedAt).toBeTruthy();
    const undismissed = await app.request(
      `/api/v1/workspaces/main/comments/${question.id}/undismiss`,
      sessionInit(cookie, "POST", {}),
    );
    expect(undismissed.status).toBe(200);
    const confirmed = await app.request(
      "/api/v1/workspaces/main/reminders/confirm",
      sessionInit(cookie, "POST", { ids: [task.id] }),
    );
    expect(confirmed.status).toBe(200);
    const seen = await app.request(
      "/api/v1/workspaces/main/agent-changes/seen",
      sessionInit(cookie, "POST", { at: "2026-01-01T00:00:00.000Z" }),
    );
    expect(seen.status).toBe(200);

    // Instead of dismissing, an agent edits or deletes its own comment.
    const edited = await app.request(`/api/v1/workspaces/main/comments/${question.id}`, {
      method: "PATCH",
      headers: agentHeaders,
      body: JSON.stringify({ body: "Question edited?" }),
    });
    expect(edited.status).toBe(200);
    const deleted = await app.request(`/api/v1/workspaces/main/comments/${question.id}`, {
      method: "DELETE",
      headers: agentHeaders,
    });
    expect(deleted.status).toBe(204);
    const home = await json<{ needsYou: unknown[] }>(
      await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: cookie } }),
    );
    expect(home.needsYou).toEqual([]);
  });

  it("caps seen at at the server time without hiding same-second changes", async () => {
    let now = new Date("2026-12-22T10:00:00.250Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Board" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const agent = { ...ctx, actor: "token:Agent" };
    now = new Date("2026-12-22T10:00:00.500Z");
    await updateTask(agent, task.id, { priority: "high" });
    const marked = await markAgentChangesSeen(ctx, { at: "2027-01-01T00:00:00.000Z" });
    expect(marked.personal.agentSeenAt).toBe("2026-12-22T10:00:00.500Z");
    expect((await getAgentChanges(ctx)).total).toBe(0);
    await updateTask(agent, task.id, { title: "Edited" });
    const feed = await getAgentChanges(ctx);
    expect(feed.total).toBe(1);
    expect(feed.entries[0]?.changes.fields.some((field) => field.field === "title")).toBe(true);
  });
});
