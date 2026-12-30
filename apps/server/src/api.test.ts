import { acquireServerLock } from "@taskboard/core";
import { useTestDb } from "@taskboard/database/testing";
import { describe, expect, it } from "vitest";
import { json, sessionInit, setupApp, TEST_USER } from "./test-util";

describe("api", () => {
  it("round-trips custom properties through REST and filters/sorts tasks by property", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string; key: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Props", key: "PRP" }),
      ),
    );
    const propertyRes = await app.request(
      `/api/v1/workspaces/main/boards/${board.id}/properties`,
      sessionInit(cookie, "POST", {
        name: "Area",
        type: "select",
        options: [{ name: "Backend" }, { name: "Frontend" }],
      }),
    );
    expect(propertyRes.status).toBe(201);
    const property = await json<{ id: string; options: { id: string; name: string }[] }>(propertyRes);
    const backend = property.options[0];
    const frontend = property.options[1];
    if (!backend || !frontend) throw new Error("options missing");

    const taskRes = await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", {
        title: "API task",
        boardId: board.id,
        properties: { Area: "Backend" },
      }),
    );
    expect(taskRes.status).toBe(201);
    const task = await json<{ id: string; identifier: string; properties: Record<string, unknown> }>(taskRes);
    expect(task.properties[property.id]).toBe(backend.id);

    const patched = await app.request(
      `/api/v1/workspaces/main/tasks/${task.identifier}`,
      sessionInit(cookie, "PATCH", { properties: { Area: "Frontend" } }),
    );
    expect(patched.status).toBe(200);
    expect((await json<{ properties: Record<string, unknown> }>(patched)).properties[property.id]).toBe(
      frontend.id,
    );

    const boardDetail = await json<{ properties: { id: string; name: string }[] }>(
      await app.request(`/api/v1/workspaces/main/boards/${board.id}`, { headers: { Cookie: cookie } }),
    );
    expect(boardDetail.properties.map((item) => item.name)).toEqual(["Area"]);

    const cards = await json<{ columns: { tasks: { id: string; properties: Record<string, unknown> }[] }[] }>(
      await app.request(
        `/api/v1/workspaces/main/boards/${board.id}/cards?property=Area&propertyOp=equals&propertyValue=Frontend&sortByProperty=Area`,
        { headers: { Cookie: cookie } },
      ),
    );
    expect(cards.columns.flatMap((column) => column.tasks).map((item) => item.id)).toEqual([task.id]);
  });

  it("refuses a null boardId on task patch and bulk updates", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Boards" })),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Task", boardId: board.id }),
      ),
    );
    const patch = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}`,
      sessionInit(cookie, "PATCH", { boardId: null }),
    );
    expect(patch.status).toBe(400);
    expect((await json<{ error: { code: string } }>(patch)).error.code).toBe("invalid");
    const bulk = await app.request(
      "/api/v1/workspaces/main/tasks/bulk",
      sessionInit(cookie, "POST", { ids: [task.id], boardId: null }),
    );
    expect(bulk.status).toBe(400);
    expect((await json<{ error: { code: string } }>(bulk)).error.code).toBe("invalid");
  });

  it("answers 201 when duplicating a task without an idempotency key", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Copy" })),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Original", boardId: board.id }),
      ),
    );
    const duplicate = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}/duplicate`,
      sessionInit(cookie, "POST"),
    );
    expect(duplicate.status).toBe(201);
  });

  it("maps an unknown task identifier to 404", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const res = await app.request("/api/v1/workspaces/main/tasks/NOPE-999", { headers: { Cookie: cookie } });
    expect(res.status).toBe(404);
    const body = await json<{ error: { code: string } }>(res);
    expect(body.error.code).toBe("not_found");
  });

  it("maps an invalid request body to 400", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const res = await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(cookie, "POST", { name: 123 }),
    );
    expect(res.status).toBe(400);
    const body = await json<{ error: { code: string; details?: unknown } }>(res);
    expect(body.error.code).toBe("invalid");
    expect(body.error.details).toBeTruthy();
  });

  it("runs create board -> create task -> complete -> fetch by KEY-N", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const boardRes = await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(cookie, "POST", { name: "Website" }),
    );
    expect(boardRes.status).toBe(201);
    const board = await json<{ id: string; key: string; stages: { id: string }[] }>(boardRes);
    expect(board.key).toBe("WEB");
    expect(board.stages).toHaveLength(3);

    const taskRes = await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "Ship it", boardId: board.id }),
    );
    expect(taskRes.status).toBe(201);
    const task = await json<{ id: string; identifier: string; status: string }>(taskRes);
    expect(task.identifier).toBe("WEB-1");
    expect(task.status).toBe("open");

    const completeRes = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}/complete`,
      sessionInit(cookie, "POST", {}),
    );
    expect(completeRes.status).toBe(200);
    const completed = await json<{ completedIds: string[] }>(completeRes);
    expect(completed.completedIds).toContain(task.id);

    const byKey = await app.request(`/api/v1/workspaces/main/tasks/${task.identifier}`, {
      headers: { Cookie: cookie },
    });
    expect(byKey.status).toBe(200);
    const fetched = await json<{ id: string; status: string; completedAt: string | null }>(byKey);
    expect(fetched.id).toBe(task.id);
    expect(fetched.status).toBe("done");
    expect(fetched.completedAt).toBeTruthy();
  });

  it("accepts a board key in /boards/:key and filters cards by label and q without notes", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();

    const boardRes = await app.request(
      "/api/v1/workspaces/main/boards",
      sessionInit(cookie, "POST", { name: "Website", key: "WEB" }),
    );
    const board = await json<{ id: string; key: string; stages: { id: string }[] }>(boardRes);
    const byKey = await app.request("/api/v1/workspaces/main/boards/web", { headers: { Cookie: cookie } });
    expect(byKey.status).toBe(200);
    expect((await json<{ id: string }>(byKey)).id).toBe(board.id);

    const label = await json<{ id: string }>(
      await app.request(
        `/api/v1/workspaces/main/boards/${board.key}/labels`,
        sessionInit(cookie, "POST", { name: "urgent" }),
      ),
    );
    const otherLabel = await json<{ id: string }>(
      await app.request(
        `/api/v1/workspaces/main/boards/${board.id}/labels`,
        sessionInit(cookie, "POST", { name: "later" }),
      ),
    );
    const matching = await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", {
        title: "Ship it",
        notes: "contains a needle in the body",
        boardId: "web",
        labelIds: [label.id],
      }),
    );
    expect(matching.status).toBe(201);
    const matchTask = await json<{ id: string; labels: { id: string }[] }>(matching);
    expect(matchTask.labels.map((l) => l.id)).toEqual([label.id]);
    await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "Other", boardId: board.id, labelIds: [otherLabel.id] }),
    );

    const cardsRes = await app.request(
      `/api/v1/workspaces/main/boards/${board.key}/cards?labelId=${label.id}&q=needle`,
      {
        headers: { Cookie: cookie },
      },
    );
    expect(cardsRes.status).toBe(200);
    const cards = await json<{
      columns: { tasks: { id: string; notes?: unknown; hasNotes: boolean }[] }[];
    }>(cardsRes);
    const cardTasks = cards.columns.flatMap((column) => column.tasks);
    expect(cardTasks.map((task) => task.id)).toEqual([matchTask.id]);
    expect(cardTasks[0]?.hasNotes).toBe(true);
    expect(cardTasks[0]).not.toHaveProperty("notes");

    const comma = await app.request(
      `/api/v1/workspaces/main/boards/${board.id}/cards?labelId=${label.id},${otherLabel.id}&q=`,
      { headers: { Cookie: cookie } },
    );
    expect(comma.status).toBe(200);
    const commaCards = await json<{ columns: { tasks: { id: string }[] }[] }>(comma);
    expect(commaCards.columns.flatMap((column) => column.tasks)).toHaveLength(2);
  });

  it("rejects request bodies over 1 MB with a JSON 413 error", async () => {
    const { app } = await setupApp();
    const res = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Taskboard": "1" },
      body: JSON.stringify({ username: "alex", password: "x".repeat(1_048_577) }),
    });
    expect(res.status).toBe(413);
    expect(res.headers.get("connection")).toBe("close");
    const body = await json<{ error: { code: string } }>(res);
    expect(body.error.code).toBe("payload_too_large");
  });

  it("edits a 180,000-character Japanese description", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Long notes" }),
      ),
    );
    const first = "あ".repeat(180_000);
    const second = "い".repeat(180_000);
    const created = await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "Long", notes: first, boardId: board.id }),
    );
    expect(created.status).toBe(201);
    const task = await json<{ id: string }>(created);

    const edited = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}`,
      sessionInit(cookie, "PATCH", {
        notes: second,
        expected: { notes: first },
      }),
    );
    expect(edited.status).toBe(200);
    expect((await json<{ notes: string }>(edited)).notes).toBe(second);
  });

  it("returns 409 stale_write with the current task and guards text PATCHes", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Conflicts" })),
    );
    const task = await json<{ id: string; title: string; notes: string | null }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Started", notes: "Old", boardId: board.id }),
      ),
    );

    const first = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}`,
      sessionInit(cookie, "PATCH", { title: "Agent title", expected: { title: "Started" } }),
    );
    expect(first.status).toBe(200);

    const stale = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}`,
      sessionInit(cookie, "PATCH", { title: "Mine", expected: { title: "Started" } }),
    );
    expect(stale.status).toBe(409);
    const body = await json<{
      error: { code: string; message: string; details?: { task: { title: string; notes: string } } };
    }>(stale);
    expect(body.error.code).toBe("stale_write");
    expect(body.error.details?.task).toMatchObject({
      id: task.id,
      title: "Agent title",
      notes: "Old",
    });

    const current = await json<{ title: string }>(
      await app.request(`/api/v1/workspaces/main/tasks/${task.id}`, { headers: { Cookie: cookie } }),
    );
    expect(current.title).toBe("Agent title");
  });

  it("returns 409 stale_write with the current comment for guarded comment PATCHes", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Comments" })),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Task", boardId: board.id }),
      ),
    );
    const comment = await json<{ id: string; body: string }>(
      await app.request(
        `/api/v1/workspaces/main/tasks/${task.id}/comments`,
        sessionInit(cookie, "POST", { body: "Started" }),
      ),
    );

    const matched = await app.request(
      `/api/v1/workspaces/main/comments/${comment.id}`,
      sessionInit(cookie, "PATCH", { body: "Agent", expected: { body: "Started" } }),
    );
    expect(matched.status).toBe(200);

    const stale = await app.request(
      `/api/v1/workspaces/main/comments/${comment.id}`,
      sessionInit(cookie, "PATCH", { body: "Mine", expected: { body: "Started" } }),
    );
    expect(stale.status).toBe(409);
    const body = await json<{
      error: { code: string; message: string; details?: { comment: { id: string; body: string } } };
    }>(stale);
    expect(body.error.code).toBe("stale_write");
    expect(body.error.details?.comment).toMatchObject({ id: comment.id, body: "Agent" });

    const same = await app.request(
      `/api/v1/workspaces/main/comments/${comment.id}`,
      sessionInit(cookie, "PATCH", { body: "Agent", expected: { body: "Started" } }),
    );
    expect(same.status).toBe(200);

    const unguarded = await app.request(
      `/api/v1/workspaces/main/comments/${comment.id}`,
      sessionInit(cookie, "PATCH", { body: "Unguarded" }),
    );
    expect(unguarded.status).toBe(200);
  });

  it("round-trips task dependencies through create, add, remove and the waiting filter", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Deps" })),
    );
    const a = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "A", boardId: board.id }),
      ),
    );
    const bRes = await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "B", boardId: board.id, dependsOn: [a.identifier] }),
    );
    expect(bRes.status).toBe(201);
    const b = await json<{
      id: string;
      identifier: string;
      openDependencies: number;
      dependsOn: { id: string; identifier: string }[];
    }>(bRes);
    expect(b.openDependencies).toBe(1);
    expect(b.dependsOn.map((dep) => dep.id)).toEqual([a.id]);

    const c = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "C", boardId: board.id, dependsOn: [b.identifier] }),
      ),
    );
    const added = await app.request(
      `/api/v1/workspaces/main/tasks/${c.id}`,
      sessionInit(cookie, "PATCH", { addDependsOn: [a.identifier] }),
    );
    expect(added.status).toBe(200);
    expect(
      (await json<{ dependsOn: { id: string }[] }>(added)).dependsOn.map((dep) => dep.id).sort(),
    ).toEqual([a.id, b.id].sort());
    const removed = await app.request(
      `/api/v1/workspaces/main/tasks/${c.id}`,
      sessionInit(cookie, "PATCH", { removeDependsOn: [b.identifier] }),
    );
    expect(removed.status).toBe(200);
    expect((await json<{ dependsOn: { id: string }[] }>(removed)).dependsOn.map((dep) => dep.id)).toEqual([
      a.id,
    ]);

    const waiting = await json<{ tasks: { id: string }[] }>(
      await app.request(`/api/v1/workspaces/main/tasks?boardId=${board.id}&waiting=true`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(waiting.tasks.map((task) => task.id).sort()).toEqual([b.id, c.id].sort());
    const ready = await json<{ tasks: { id: string }[] }>(
      await app.request(`/api/v1/workspaces/main/tasks?boardId=${board.id}&waiting=false`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(ready.tasks.map((task) => task.id)).toEqual([a.id]);
  });

  it("lets no cache keep an answer, and still says 304 to whoever kept the ETag themselves", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const res = await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const tag = res.headers.get("etag");
    expect(tag).toBeTruthy();
    const cached = await app.request("/api/v1/workspaces/main/boards", {
      headers: { Cookie: cookie, "If-None-Match": tag ?? "" },
    });
    expect(cached.status).toBe(304);
    expect(cached.headers.get("cache-control")).toBe("no-store");
    expect(cached.headers.get("etag")).toBe(tag);
  });

  it("completes a repeating task again after an undo, however often the same request is sent", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const at = "/api/v1/workspaces/main";
    const send = async <T>(method: string, path: string, body?: unknown, key?: string): Promise<T> => {
      const init = sessionInit(cookie, method, body);
      const headers = {
        ...(init.headers as Record<string, string>),
        ...(key ? { "Idempotency-Key": key } : {}),
      };
      const res = await app.request(`${at}${path}`, { ...init, headers });
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
      return await json<T>(res);
    };
    const board = await send<{ id: string }>("POST", "/boards", { name: "Repeat" });
    const input = { title: "Daily", boardId: board.id, dueAt: "2030-01-01", recurrence: "daily" };
    const task = await send<{ id: string }>("POST", "/tasks", input, "create");
    type Completed = { completedIds: string[]; spawned: { id: string } | null };
    const complete = () => send<Completed>("POST", `/tasks/${task.id}/complete`, {}, "complete");

    const first = await complete();
    expect(await complete()).toMatchObject({ completedIds: [], spawned: null });
    await send("POST", `/tasks/${task.id}/reopen`, { undoCompletion: true });
    // The key of the task itself still leads to it.
    expect((await send<{ id: string }>("POST", "/tasks", input, "create")).id).toBe(task.id);
    const second = await complete();
    expect(second.completedIds).toEqual([task.id]);
    expect(second.spawned?.id).not.toBe(first.spawned?.id);
    expect(await complete()).toMatchObject({ completedIds: [], spawned: null });
    const { tasks } = await send<{ tasks: { id: string }[] }>("GET", "/tasks?status=open");
    expect(tasks.map((item) => item.id)).toEqual([second.spawned?.id]);
    expect(await send("GET", "/trash")).toEqual({ items: [], total: 0 });
  });

  it("makes REST creates idempotent per actor and key", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const post = (path: string, body: unknown, key: string, init = sessionInit(cookie, "POST", body)) =>
      app.request(path, {
        ...init,
        headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": key },
      });

    const boardRes = await post(
      "/api/v1/workspaces/main/boards",
      { name: "Idempotent", key: "IDM" },
      "board-1",
    );
    expect(boardRes.status).toBe(201);
    const board = await json<{ id: string; key: string; stages: { id: string }[] }>(boardRes);
    const boardAgainRes = await post(
      "/api/v1/workspaces/main/boards",
      { name: "Idempotent", key: "IDM" },
      "board-1",
    );
    expect(boardAgainRes.status).toBe(201);
    const boardAgain = await json<{ id: string; stages: { id: string }[] }>(boardAgainRes);
    expect(boardAgain.id).toBe(board.id);
    expect(boardAgain.stages.map((stage) => stage.id)).toEqual(board.stages.map((stage) => stage.id));
    const boards = await json<{ id: string }[]>(
      await app.request("/api/v1/workspaces/main/boards", { headers: { Cookie: cookie } }),
    );
    expect(boards.map((item) => item.id)).toEqual([board.id]);

    const different = await post("/api/v1/workspaces/main/boards", { name: "Different" }, "board-1");
    expect(different.status).toBe(409);
    const differentBody = await json<{ error: { code: string; message: string } }>(different);
    expect(differentBody.error.code).toBe("idempotency_conflict");
    expect(differentBody.error.message).toBeTruthy();
    const differentKind = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Wrong kind", boardId: board.id },
      "board-1",
    );
    expect(differentKind.status).toBe(409);
    expect((await json<{ error: { code: string } }>(differentKind)).error.code).toBe("idempotency_conflict");
    const tooLong = await post("/api/v1/workspaces/main/tasks", { title: "Too long" }, "x".repeat(101));
    expect(tooLong.status).toBe(400);

    const failed = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Bad due", boardId: board.id, dueAt: "soon" },
      "task-fail",
    );
    expect(failed.status).toBe(400);
    const retried = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Good due", boardId: board.id },
      "task-fail",
    );
    expect(retried.status).toBe(201);

    const taskRes = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Once", boardId: board.id },
      "task-1",
    );
    expect(taskRes.status).toBe(201);
    const task = await json<{ id: string; identifier: string; title: string }>(taskRes);
    const activityBefore = await json<{ action: string }[]>(
      await app.request(`/api/v1/workspaces/main/activity?taskId=${task.id}&limit=100`, {
        headers: { Cookie: cookie },
      }),
    );
    const taskAgainRes = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Once", boardId: board.id },
      "task-1",
    );
    expect(taskAgainRes.status).toBe(201);
    expect((await json<{ id: string }>(taskAgainRes)).id).toBe(task.id);
    const activityAfter = await json<{ action: string }[]>(
      await app.request(`/api/v1/workspaces/main/activity?taskId=${task.id}&limit=100`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(activityAfter.length).toBe(activityBefore.length);
    await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}`,
      sessionInit(cookie, "PATCH", { title: "Renamed" }),
    );
    const taskCurrentRes = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Once", boardId: board.id },
      "task-1",
    );
    expect(taskCurrentRes.status).toBe(201);
    expect(await json<{ id: string; title: string }>(taskCurrentRes)).toMatchObject({
      id: task.id,
      title: "Renamed",
    });
    const allTasks = await json<{ tasks: { id: string }[] }>(
      await app.request(`/api/v1/workspaces/main/tasks?boardId=${board.id}&limit=50`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(allTasks.tasks.filter((item) => item.id === task.id)).toHaveLength(1);

    const commentRes = await post(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      { body: "Hello" },
      "comment-1",
    );
    expect(commentRes.status).toBe(201);
    const comment = await json<{ id: string; body: string }>(commentRes);
    const commentAgainRes = await post(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      { body: "Hello" },
      "comment-1",
    );
    expect(commentAgainRes.status).toBe(201);
    expect((await json<{ id: string }>(commentAgainRes)).id).toBe(comment.id);
    const comments = await json<{ comments: { id: string }[]; total: number }>(
      await app.request(`/api/v1/workspaces/main/tasks/${task.id}/comments`, { headers: { Cookie: cookie } }),
    );
    expect(comments.total).toBe(1);
    expect(comments.comments.map((item) => item.id)).toEqual([comment.id]);
    const commentConflict = await post(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      { body: "Different" },
      "comment-1",
    );
    expect(commentConflict.status).toBe(409);
    expect((await json<{ error: { code: string } }>(commentConflict)).error.code).toBe(
      "idempotency_conflict",
    );

    const defaultedBoardRes = await post(
      "/api/v1/workspaces/main/boards",
      { name: "Defaults" },
      "board-defaults",
    );
    expect(defaultedBoardRes.status).toBe(201);
    const defaultedBoard = await json<{ id: string }>(defaultedBoardRes);
    const defaultedAgainRes = await post(
      "/api/v1/workspaces/main/boards",
      { name: "Defaults", description: null, stages: ["Backlog", "Doing", "Done"] },
      "board-defaults",
    );
    expect(defaultedAgainRes.status).toBe(201);
    expect((await json<{ id: string }>(defaultedAgainRes)).id).toBe(defaultedBoard.id);

    const resolvedRes = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Resolved", boardId: board.key },
      "task-resolved",
    );
    expect(resolvedRes.status).toBe(201);
    const resolved = await json<{ id: string; identifier: string }>(resolvedRes);
    const resolvedAgainRes = await post(
      "/api/v1/workspaces/main/tasks",
      {
        title: "Resolved",
        boardId: board.id,
        notes: null,
        status: "open",
        priority: "none",
        dueAt: null,
        remindOffset: null,
        recurrence: null,
        parentTaskId: null,
        labelIds: [],
        properties: {},
        dependsOn: [],
      },
      "task-resolved",
    );
    expect(resolvedAgainRes.status).toBe(201);
    expect((await json<{ id: string }>(resolvedAgainRes)).id).toBe(resolved.id);

    const resolvedCommentRes = await post(
      `/api/v1/workspaces/main/tasks/${resolved.identifier}/comments`,
      { body: "  Trimmed  " },
      "comment-resolved",
    );
    expect(resolvedCommentRes.status).toBe(201);
    const resolvedComment = await json<{ id: string }>(resolvedCommentRes);
    const resolvedCommentAgainRes = await post(
      `/api/v1/workspaces/main/tasks/${resolved.id}/comments`,
      { body: "Trimmed", needsAnswer: false },
      "comment-resolved",
    );
    expect(resolvedCommentAgainRes.status).toBe(201);
    expect((await json<{ id: string }>(resolvedCommentAgainRes)).id).toBe(resolvedComment.id);

    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name: "other" })),
    );
    const agentBoardRes = await app.request("/api/v1/workspaces/main/boards", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "board-1",
      },
      body: JSON.stringify({ name: "Agent board", key: "AGT" }),
    });
    expect(agentBoardRes.status).toBe(201);
    expect((await json<{ id: string }>(agentBoardRes)).id).not.toBe(board.id);

    await app.request(`/api/v1/workspaces/main/tasks/${task.id}`, sessionInit(cookie, "DELETE"));
    const afterTrash = await post(
      "/api/v1/workspaces/main/tasks",
      { title: "Once", boardId: board.id },
      "task-1",
    );
    expect(afterTrash.status).toBe(409);
    expect((await json<{ error: { code: string } }>(afterTrash)).error.code).toBe("idempotency_gone");

    const parallelBody = { title: "Parallel", boardId: board.id };
    const [firstParallel, secondParallel] = await Promise.all([
      post("/api/v1/workspaces/main/tasks", parallelBody, "parallel-1"),
      post("/api/v1/workspaces/main/tasks", parallelBody, "parallel-1"),
    ]);
    expect([firstParallel.status, secondParallel.status]).toEqual([201, 201]);
    const firstId = (await json<{ id: string }>(firstParallel)).id;
    expect((await json<{ id: string }>(secondParallel)).id).toBe(firstId);
    const parallelList = await json<{ tasks: { id: string }[] }>(
      await app.request(`/api/v1/workspaces/main/tasks?boardId=${board.id}&q=Parallel`, {
        headers: { Cookie: cookie },
      }),
    );
    expect(parallelList.tasks.map((item) => item.id)).toEqual([firstId]);
  });

  it("retries task creates after a referenced task is trashed and still refuses trashed references", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string; key: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Retry", key: "RTY" }),
      ),
    );
    const dep = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Dependency", boardId: board.id }),
      ),
    );
    const body = { title: "Waiting", boardId: board.id, dependsOn: [dep.identifier] };
    const post = (key: string, input = body) =>
      app.request("/api/v1/workspaces/main/tasks", {
        ...sessionInit(cookie, "POST", input),
        headers: {
          ...(sessionInit(cookie, "POST", input).headers as Record<string, string>),
          "Idempotency-Key": key,
        },
      });

    const first = await post("waiting-1");
    expect(first.status).toBe(201);
    const created = await json<{ id: string }>(first);
    expect(
      (await app.request(`/api/v1/workspaces/main/tasks/${dep.id}`, sessionInit(cookie, "DELETE"))).status,
    ).toBe(204);

    const retried = await post("waiting-1");
    expect(retried.status).toBe(201);
    expect((await json<{ id: string }>(retried)).id).toBe(created.id);

    const fresh = await post("waiting-2");
    expect(fresh.status).toBe(404);
    expect((await json<{ error: { code: string } }>(fresh)).error.code).toBe("not_found");
  });

  it("does not report an idempotency conflict for a comment retried after its task is trashed", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Comments" })),
    );
    const task = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Commented", boardId: board.id }),
      ),
    );
    const post = (path: string, key: string, input: unknown) =>
      app.request(path, {
        ...sessionInit(cookie, "POST", input),
        headers: {
          ...(sessionInit(cookie, "POST", input).headers as Record<string, string>),
          "Idempotency-Key": key,
        },
      });
    const first = await post(`/api/v1/workspaces/main/tasks/${task.identifier}/comments`, "comment-1", {
      body: "Hi",
    });
    expect(first.status).toBe(201);
    expect(
      (await app.request(`/api/v1/workspaces/main/tasks/${task.id}`, sessionInit(cookie, "DELETE"))).status,
    ).toBe(204);

    const retried = await post(`/api/v1/workspaces/main/tasks/${task.identifier}/comments`, "comment-1", {
      body: "Hi",
    });
    expect(retried.status).toBe(409);
    expect((await json<{ error: { code: string } }>(retried)).error.code).toBe("idempotency_gone");

    const fresh = await post(`/api/v1/workspaces/main/tasks/${task.id}/comments`, "comment-2", {
      body: "Hi",
    });
    expect(fresh.status).toBe(404);
    expect((await json<{ error: { code: string } }>(fresh)).error.code).toBe("not_found");
  });

  it("supports idempotency keys for stage creates and task duplicates", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string; key: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Keys", key: "KEY" }),
      ),
    );
    const post = (path: string, key: string, input: unknown) =>
      app.request(path, {
        ...sessionInit(cookie, "POST", input),
        headers: {
          ...(sessionInit(cookie, "POST", input).headers as Record<string, string>),
          "Idempotency-Key": key,
        },
      });

    const stagePost = (ref: string, key: string, input: unknown) =>
      post(`/api/v1/workspaces/main/boards/${ref}/stages`, key, input);
    const stageInput = { name: "Review", color: "blue" };
    const stageFirst = await stagePost(board.id, "stage-1", stageInput);
    expect(stageFirst.status).toBe(201);
    const stage = await json<{ id: string }>(stageFirst);
    const stageAgain = await stagePost(board.key, "stage-1", stageInput);
    expect(stageAgain.status).toBe(201);
    expect((await json<{ id: string }>(stageAgain)).id).toBe(stage.id);
    const stageConflict = await stagePost(board.id, "stage-1", { name: "Different" });
    expect(stageConflict.status).toBe(409);
    expect((await json<{ error: { code: string } }>(stageConflict)).error.code).toBe("idempotency_conflict");
    const stages = await json<{ id: string; name: string }[]>(
      await app.request(`/api/v1/workspaces/main/boards/${board.id}/stages`, { headers: { Cookie: cookie } }),
    );
    expect(stages.filter((item) => item.name === "Review")).toHaveLength(1);

    const task = await json<{ id: string; identifier: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Original", boardId: board.id }),
      ),
    );
    await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "Subtask", boardId: board.id, parentTaskId: task.id }),
    );
    const dupFirst = await post(`/api/v1/workspaces/main/tasks/${task.identifier}/duplicate`, "dup-1", {});
    expect(dupFirst.status).toBe(201);
    const duplicate = await json<{ task: { id: string }; subtasks: number }>(dupFirst);
    expect(duplicate.subtasks).toBe(1);
    const dupAgain = await post(`/api/v1/workspaces/main/tasks/${task.id}/duplicate`, "dup-1", {});
    expect(dupAgain.status).toBe(201);
    expect(await json<{ task: { id: string }; subtasks: number }>(dupAgain)).toMatchObject({
      task: { id: duplicate.task.id },
      subtasks: 1,
    });
    const listed = await json<{ total: number }>(
      await app.request(`/api/v1/workspaces/main/tasks?boardId=${board.id}`, { headers: { Cookie: cookie } }),
    );
    expect(listed.total).toBe(4);
  });

  it("scopes idempotency keys by API token instead of token name", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const createToken = async () => {
      const res = await app.request(
        "/api/v1/workspaces/main/tokens",
        sessionInit(cookie, "POST", { name: "agent" }),
      );
      return json<{ token: string; record: { id: string } }>(res);
    };
    const postBoard = (token: string) =>
      app.request("/api/v1/workspaces/main/boards", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "board-1",
        },
        body: JSON.stringify({ name: "Agent board" }),
      });

    const first = await createToken();
    const initial = await postBoard(first.token);
    expect(initial.status).toBe(201);
    const initialBoard = await json<{ id: string }>(initial);

    const revoked = await app.request(
      `/api/v1/workspaces/main/tokens/${first.record.id}`,
      sessionInit(cookie, "DELETE"),
    );
    expect(revoked.status).toBe(204);

    const second = await createToken();
    const retried = await postBoard(second.token);
    expect(retried.status).toBe(201);
    expect((await json<{ id: string }>(retried)).id).not.toBe(initialBoard.id);
  });

  it("keeps session idempotency keys across a username change", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const postBoard = () =>
      app.request("/api/v1/workspaces/main/boards", {
        ...sessionInit(cookie, "POST", { name: "Username board" }),
        headers: {
          ...(sessionInit(cookie, "POST", { name: "Username board" }).headers as Record<string, string>),
          "Idempotency-Key": "board-username",
        },
      });

    const initial = await postBoard();
    expect(initial.status).toBe(201);
    const board = await json<{ id: string }>(initial);

    const renamed = await app.request(
      "/api/v1/auth/username",
      sessionInit(cookie, "POST", { current: TEST_USER.password, username: "newname" }),
    );
    expect(renamed.status).toBe(200);

    const retried = await postBoard();
    expect(retried.status).toBe(201);
    expect((await json<{ id: string }>(retried)).id).toBe(board.id);
  });

  it("creates a question comment with suggested answers once per idempotency key", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const post = (path: string, body: unknown, key: string) =>
      app.request(path, {
        ...sessionInit(cookie, "POST", body),
        headers: {
          ...(sessionInit(cookie, "POST", body).headers as Record<string, string>),
          "Idempotency-Key": key,
        },
      });
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Answers", key: "ANS" }),
      ),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Pricing", boardId: board.id }),
      ),
    );
    const payload = { body: "Which price?", needsAnswer: true, suggestedAnswers: [" €49 ", "€99"] };
    const first = await post(`/api/v1/workspaces/main/tasks/${task.id}/comments`, payload, "question-1");
    expect(first.status).toBe(201);
    const question = await json<{ id: string; suggestedAnswers: string[] }>(first);
    expect(question.suggestedAnswers).toEqual(["€49", "€99"]);

    const again = await post(`/api/v1/workspaces/main/tasks/${task.id}/comments`, payload, "question-1");
    expect(again.status).toBe(201);
    expect((await json<{ id: string }>(again)).id).toBe(question.id);
    const listed = await json<{ comments: { id: string; suggestedAnswers: string[] }[]; total: number }>(
      await app.request(`/api/v1/workspaces/main/tasks/${task.id}/comments`, { headers: { Cookie: cookie } }),
    );
    expect(listed.total).toBe(1);
    expect(listed.comments[0]).toMatchObject({ id: question.id, suggestedAnswers: ["€49", "€99"] });

    const invalid = await post(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      { body: "No question", suggestedAnswers: ["€49"] },
      "question-2",
    );
    expect(invalid.status).toBe(400);
    expect((await json<{ error: { code: string } }>(invalid)).error.code).toBe("invalid");
  });

  it("refuses a second server on the same database but allows restart after release", async () => {
    const testDb = await useTestDb();
    const first = await acquireServerLock(testDb.url);
    try {
      await expect(acquireServerLock(testDb.url, { timeoutMs: 150 })).rejects.toThrow(
        /already using this database/i,
      );
    } finally {
      await first.release();
    }
    const restarted = await acquireServerLock(testDb.url);
    await restarted.release();
  });

  it("turns NUL text into a validation error instead of a server error", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "NUL" })),
    );
    const res = await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "Bad\u0000title", boardId: board.id }),
    );
    expect(res.status).toBe(400);
    const body = await json<{ error: { code: string; message: string } }>(res);
    expect(body.error.code).toBe("invalid");
    expect(body.error.message).toBe("Text must not contain NUL characters");
  });

  it("does not expose internal seq fields in task, comment or activity responses", async () => {
    const { app, login } = await setupApp();
    const { cookie } = await login();
    const board = await json<{ id: string }>(
      await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Seq" })),
    );
    const task = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/tasks",
        sessionInit(cookie, "POST", { title: "Seq task", boardId: board.id }),
      ),
    );
    const commented = await app.request(
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      sessionInit(cookie, "POST", { body: "hello" }),
    );
    expect(commented.status).toBe(201);
    const hasSeq = (value: unknown): boolean => {
      if (Array.isArray(value)) return value.some(hasSeq);
      if (value && typeof value === "object") {
        return Object.entries(value).some(([key, item]) => key === "seq" || hasSeq(item));
      }
      return false;
    };
    for (const url of [
      `/api/v1/workspaces/main/tasks/${task.id}`,
      `/api/v1/workspaces/main/tasks/${task.id}/comments`,
      `/api/v1/workspaces/main/activity?taskId=${task.id}&limit=20`,
      "/api/v1/workspaces/main/activity?limit=20",
    ]) {
      const res = await app.request(url, { headers: { Cookie: cookie } });
      expect(res.status, url).toBe(200);
      expect(hasSeq(await json<unknown>(res)), url).toBe(false);
    }
  });
});
