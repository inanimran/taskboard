import { describe, expect, it } from "vitest";
import { startReminderLoop } from "./reminders";
import { addAccount, json, sessionInit, setupApp, streamsClosed, WS } from "./test-util";

describe("assigning api", () => {
  it("rests assignments, filters and the assignment seen marker over REST", async () => {
    const { app, db, login } = await setupApp();
    const { cookie } = await login();
    const blair = await addAccount(db, "blair", "blair password");
    const carol = await addAccount(db, "carol", "carol password");
    const { cookie: blairCookie } = await login("blair", "blair password");
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Assign", key: "ASN" }),
      ),
    );

    const create = (body: Record<string, unknown>, key?: string) =>
      app.request("/api/v1/workspaces/main/tasks", {
        ...sessionInit(cookie, "POST", body),
        ...(key
          ? {
              headers: {
                ...(sessionInit(cookie, "POST", body).headers as Record<string, string>),
                "Idempotency-Key": key,
              },
            }
          : {}),
      });
    const createdRes = await create({
      title: "For Blair",
      boardId: board.id,
      assigneeId: blair.id,
      dueAt: "2026-12-23",
    });
    expect(createdRes.status).toBe(201);
    const task = await json<{
      id: string;
      assigneeId: string;
      assignee: { username: string; disabled: boolean };
      assignedBy: string;
      assignedAt: string;
      assignmentSeenAt: string | null;
    }>(createdRes);
    expect(task).toMatchObject({
      assigneeId: blair.id,
      assignee: { username: "blair", disabled: false },
      assignedBy: "alex",
      assignmentSeenAt: null,
    });

    const unassigned = await json<{ id: string }>(
      await create({ title: "Nobody", boardId: board.id, dueAt: "2026-12-23" }),
    );
    const unknown = await create({ title: "Bad", boardId: board.id, assigneeId: "missing-user" });
    expect(unknown.status).toBe(400);
    expect((await json<{ error: { code: string; message: string } }>(unknown)).error).toMatchObject({
      code: "invalid",
    });

    const emptyFilter = await app.request("/api/v1/workspaces/main/tasks?assigneeId=", {
      headers: { Cookie: cookie },
    });
    expect(emptyFilter.status).toBe(400);
    expect((await json<{ error: { code: string } }>(emptyFilter)).error.code).toBe("invalid");
    const emptyCards = await app.request(`/api/v1/workspaces/main/boards/${board.id}/cards?assigneeId=`, {
      headers: { Cookie: cookie },
    });
    expect(emptyCards.status).toBe(400);
    const emptyCalendar = await app.request(
      "/api/v1/workspaces/main/calendar?from=2026-12-23&to=2026-12-23&assigneeId=",
      {
        headers: { Cookie: cookie },
      },
    );
    expect(emptyCalendar.status).toBe(400);

    const list = async (query: string, cookieValue = cookie) =>
      (
        await json<{ tasks: { id: string }[] }>(
          await app.request(`/api/v1/workspaces/main/tasks?${query}`, { headers: { Cookie: cookieValue } }),
        )
      ).tasks.map((item) => item.id);
    expect(await list(`boardId=${board.id}&assigneeId=${blair.id}`)).toEqual([task.id]);
    expect(await list(`boardId=${board.id}&assigneeId=me`, blairCookie)).toEqual([task.id]);
    expect(await list(`boardId=${board.id}&assigneeId=unassigned`)).toEqual([unassigned.id]);
    expect((await list(`boardId=${board.id}&assigneeId=me,unassigned`, blairCookie)).sort()).toEqual(
      [task.id, unassigned.id].sort(),
    );

    const cards = await json<{ columns: { tasks: { id: string }[] }[] }>(
      await app.request(`/api/v1/workspaces/main/boards/${board.id}/cards?assigneeId=me,unassigned`, {
        headers: { Cookie: blairCookie },
      }),
    );
    expect(cards.columns.flatMap((column) => column.tasks.map((item) => item.id)).sort()).toEqual(
      [task.id, unassigned.id].sort(),
    );
    const calendar = await json<{ id: string }[]>(
      await app.request(
        `/api/v1/workspaces/main/calendar?from=2026-12-23&to=2026-12-23&assigneeId=unassigned`,
        {
          headers: { Cookie: cookie },
        },
      ),
    );
    expect(calendar.map((item) => item.id)).toEqual([unassigned.id]);

    const home = await json<{
      assignedToYou: { id: string }[];
      counts: { assignedToYou: number };
    }>(await app.request("/api/v1/workspaces/main/home", { headers: { Cookie: blairCookie } }));
    expect(home.assignedToYou.map((item) => item.id)).toEqual([task.id]);
    expect(home.counts.assignedToYou).toBe(1);

    const seen = await json<{ seen: string[] }>(
      await app.request(
        "/api/v1/workspaces/main/assignments/seen",
        sessionInit(blairCookie, "POST", { ids: [task.id] }),
      ),
    );
    expect(seen.seen).toEqual([task.id]);
    const seenAgain = await json<{ seen: string[] }>(
      await app.request(
        "/api/v1/workspaces/main/assignments/seen",
        sessionInit(blairCookie, "POST", { ids: [task.id] }),
      ),
    );
    expect(seenAgain.seen).toEqual([]);
    const wrong = await json<{ seen: string[] }>(
      await app.request(
        "/api/v1/workspaces/main/assignments/seen",
        sessionInit(cookie, "POST", { ids: [task.id] }),
      ),
    );
    expect(wrong.seen).toEqual([]);
    const token = await json<{ token: string }>(
      await app.request(
        "/api/v1/workspaces/main/tokens",
        sessionInit(blairCookie, "POST", { name: "agent" }),
      ),
    );
    const refusedToken = await app.request("/api/v1/workspaces/main/assignments/seen", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ ids: [task.id] }),
    });
    expect(refusedToken.status).toBe(403);

    // Disabled assignee: rejected for new assignments, allowed as a no-op echo on existing tasks.
    const carolTask = await json<{ id: string }>(
      await create({ title: "For Carol", boardId: board.id, assigneeId: carol.id }),
    );
    expect(
      (
        await app.request(
          `/api/v1/server/accounts/${carol.id}`,
          sessionInit(cookie, "PATCH", { disabled: true }),
        )
      ).status,
    ).toBe(200);
    const disabledCreate = await create({
      title: "Rejected",
      boardId: board.id,
      assigneeId: carol.id,
    });
    expect(disabledCreate.status).toBe(400);
    expect((await json<{ error: { message: string } }>(disabledCreate)).error.message).toContain("disabled");
    const noop = await app.request(
      `/api/v1/workspaces/main/tasks/${carolTask.id}`,
      sessionInit(cookie, "PATCH", { title: "Still Carol", assigneeId: carol.id }),
    );
    expect(noop.status).toBe(200);
    expect((await json<{ assigneeId: string }>(noop)).assigneeId).toBe(carol.id);
    const assignDisabled = await app.request(
      `/api/v1/workspaces/main/tasks/${unassigned.id}`,
      sessionInit(cookie, "PATCH", { assigneeId: carol.id }),
    );
    expect(assignDisabled.status).toBe(400);

    const bulk = await app.request(
      "/api/v1/workspaces/main/tasks/bulk",
      sessionInit(cookie, "POST", { ids: [unassigned.id], assigneeId: blair.id }),
    );
    expect(bulk.status).toBe(200);
    expect((await json<{ tasks: number }>(bulk)).tasks).toBe(1);
    const cleared = await app.request(
      `/api/v1/workspaces/main/tasks/${unassigned.id}`,
      sessionInit(cookie, "PATCH", { assigneeId: null }),
    );
    expect(cleared.status).toBe(200);
    expect((await json<{ assigneeId: null; assignedAt: null }>(cleared)).assigneeId).toBeNull();

    // Idempotent create keeps the assignee in the canonical request.
    const first = await create({ title: "Keyed", boardId: board.id, assigneeId: blair.id }, "assign-1");
    expect(first.status).toBe(201);
    const firstTask = await json<{ id: string; assigneeId: string }>(first);
    const again = await create({ title: "Keyed", boardId: board.id, assigneeId: blair.id }, "assign-1");
    expect(again.status).toBe(201);
    expect(await json<{ id: string }>(again)).toMatchObject({ id: firstTask.id });
    const conflict = await create({ title: "Keyed", boardId: board.id, assigneeId: carol.id }, "assign-1");
    expect(conflict.status).toBe(409);
    expect((await json<{ error: { code: string } }>(conflict)).error.code).toBe("idempotency_conflict");
  });

  it("puts a turned-off person back only as an undo, and lists tasks without a date", async () => {
    const { app, db, login } = await setupApp();
    const { cookie } = await login();
    const blair = await addAccount(db, "blair", "blair password");
    const send = (path: string, method: string, body?: unknown) =>
      app.request(
        `${path.startsWith("/server/") ? "/api/v1" : WS}${path}`,
        sessionInit(cookie, method, body),
      );
    const task = await json<{ id: string }>(
      await send("/tasks", "POST", { title: "For Blair", assigneeId: blair.id }),
    );
    await send("/tasks", "POST", { title: "Dated", dueAt: "2026-12-23" });
    const undated = await json<{ tasks: { id: string }[]; total: number }>(
      await app.request("/api/v1/workspaces/main/tasks?noDate=true", { headers: { Cookie: cookie } }),
    );
    expect(undated).toMatchObject({ tasks: [{ id: task.id }], total: 1 });

    expect((await send(`/tasks/${task.id}`, "PATCH", { assigneeId: null })).status).toBe(200);
    expect((await send(`/server/accounts/${blair.id}`, "PATCH", { disabled: true })).status).toBe(200);
    expect((await send(`/tasks/${task.id}`, "PATCH", { assigneeId: blair.id })).status).toBe(400);
    const undo = { assigneeId: blair.id, undo: { assigneeId: null } };
    const restored = await send(`/tasks/${task.id}`, "PATCH", undo);
    expect(restored.status).toBe(200);
    expect(await json(restored)).toMatchObject({ assignee: { username: "blair", disabled: true } });
  });

  it("adds open task counts to the admin GET /users answer only", async () => {
    const { app, db, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    const blair = await addAccount(db, "blair", "blair password");
    const carol = await addAccount(db, "carol", "carol password");
    await addAccount(db, "admin", "admin password", { role: "admin" });
    const { cookie: blairCookie } = await login("blair", "blair password");
    const { cookie: adminCookie } = await login("admin", "admin password");
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(ownerCookie, "POST", { name: "Counts", key: "CNT" }),
      ),
    );
    const createTask = async (body: Record<string, unknown>) =>
      await json<{ id: string }>(
        await app.request(
          "/api/v1/workspaces/main/tasks",
          sessionInit(ownerCookie, "POST", { boardId: board.id, ...body }),
        ),
      );
    await createTask({ title: "Blair open", assigneeId: blair.id });
    const completed = await createTask({ title: "Blair done", assigneeId: blair.id });
    await app.request(
      `/api/v1/workspaces/main/tasks/${completed.id}/complete`,
      sessionInit(ownerCookie, "POST", {}),
    );
    const parent = await createTask({ title: "Parent" });
    await createTask({ title: "Blair child", parentTaskId: parent.id, assigneeId: blair.id });
    await createTask({ title: "Carol open", assigneeId: carol.id });
    const archivedBoard = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(ownerCookie, "POST", { name: "Archived counts", key: "ARC" }),
      ),
    );
    await createTask({ title: "Blair archived", boardId: archivedBoard.id, assigneeId: blair.id });
    const archived = await app.request(
      `/api/v1/workspaces/main/boards/${archivedBoard.id}/archive`,
      sessionInit(ownerCookie, "POST", {}),
    );
    expect(archived.status).toBe(200);

    const activeList = await json<{ tasks: { id: string }[]; total: number }>(
      await app.request(`/api/v1/workspaces/main/tasks?assigneeId=${blair.id}&status=open&limit=50`, {
        headers: { Cookie: ownerCookie },
      }),
    );
    expect(activeList.total).toBe(2);
    expect(activeList.tasks).toHaveLength(2);

    type UserRow = { id: string; username: string; openTasks?: number };
    const adminRows = await json<UserRow[]>(
      await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: ownerCookie } }),
    );
    expect(Object.fromEntries(adminRows.map((row) => [row.username, row.openTasks]))).toMatchObject({
      alex: 0,
      blair: 2,
      carol: 1,
      admin: 0,
    });
    const adminLoginRows = await json<UserRow[]>(
      await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: adminCookie } }),
    );
    expect(adminLoginRows.find((row) => row.username === "blair")?.openTasks).toBe(2);

    const memberRows = await json<UserRow[]>(
      await app.request("/api/v1/workspaces/main/members", { headers: { Cookie: blairCookie } }),
    );
    expect(memberRows.every((row) => !Object.hasOwn(row, "openTasks"))).toBe(true);
    const token = await json<{ token: string }>(
      await app.request(
        "/api/v1/workspaces/main/tokens",
        sessionInit(ownerCookie, "POST", { name: "agent" }),
      ),
    );
    const tokenRows = await json<UserRow[]>(
      await app.request("/api/v1/workspaces/main/members", {
        headers: { Authorization: `Bearer ${token.token}` },
      }),
    );
    expect(tokenRows.every((row) => !Object.hasOwn(row, "openTasks"))).toBe(true);
  });

  it("delivers reminder, confirmation and assignment-seen events only to the right person", async () => {
    let now = new Date("2099-01-05T09:00:00.000Z");
    const future = new Date("2099-01-05T10:05:00.000Z");
    const { app, db, events, login } = await setupApp({ now: () => now });
    const { cookie: ownerCookie } = await login();
    const blair = await addAccount(db, "blair", "blair password");
    const { cookie: blairCookie } = await login("blair", "blair password");
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(ownerCookie, "POST", { name: "Reminder events", key: "REM" }),
      ),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(ownerCookie, "POST", {
          title: "Due",
          boardId: board.id,
          assigneeId: blair.id,
          dueAt: "2099-01-05T10:00:00.000Z",
          remindOffset: 0,
        }),
      ),
    );

    const openStream = async (cookie: string) => {
      const res = await app.request("/api/v1/workspaces/main/events", { headers: { Cookie: cookie } });
      expect(res.status).toBe(200);
      const reader = res.body?.getReader();
      if (!reader) throw new Error("expected an SSE stream body");
      expect((await reader.read()).done).toBe(false);
      return reader;
    };
    const readUntil = async (reader: ReadableStreamDefaultReader<Uint8Array>, needle: string) => {
      const decoder = new TextDecoder();
      let received = "";
      const deadline = Date.now() + 4000;
      while (!received.includes(needle)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`timed out waiting for ${needle}; got ${received}`);
        const chunk = await Promise.race([
          reader.read(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
        ]);
        if (!chunk) throw new Error(`timed out waiting for ${needle}; got ${received}`);
        if (chunk.done) break;
        received += decoder.decode(chunk.value, { stream: true });
      }
      return received;
    };

    const blairReader = await openStream(blairCookie);
    const ownerReader = await openStream(ownerCookie);
    now = future;
    const stop = startReminderLoop({
      db,
      now: () => now,
      events,
      intervals: { reminders: 20, sessions: 3_600_000, trash: 86_400_000 },
    });
    try {
      const fired = await readUntil(blairReader, '"type":"reminder"');
      expect(fired).toContain(`"id":"${task.id}"`);

      const confirmed = await app.request(
        "/api/v1/workspaces/main/reminders/confirm",
        sessionInit(blairCookie, "POST", { ids: [task.id] }),
      );
      expect(confirmed.status, await confirmed.clone().text()).toBe(200);
      expect((await json<{ confirmed: string[] }>(confirmed)).confirmed).toEqual([task.id]);
      expect(await readUntil(blairReader, '"action":"reminder_confirmed"')).toContain(`"id":"${task.id}"`);

      const seen = await app.request(
        "/api/v1/workspaces/main/assignments/seen",
        sessionInit(blairCookie, "POST", { ids: [task.id] }),
      );
      expect((await json<{ seen: string[] }>(seen)).seen).toEqual([task.id]);
      expect(await readUntil(blairReader, '"action":"assignment_seen"')).toContain(`"id":"${task.id}"`);

      // The owner's stream gets only a later shared board event, never Blair's personal events.
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(ownerCookie, "POST", { name: "Marker", key: "MRK" }),
      );
      const ownerText = await readUntil(ownerReader, '"entity":"board"');
      expect(ownerText).not.toContain('"type":"reminder"');
      expect(ownerText).not.toContain('"action":"reminder_confirmed"');
      expect(ownerText).not.toContain('"action":"assignment_seen"');
    } finally {
      await stop();
      await blairReader.cancel().catch(() => {});
      await ownerReader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });
});
