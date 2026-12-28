import { describe, expect, it } from "vitest";
import { addAccount, json, readToEnd, sessionInit, setupApp, streamsClosed, TEST_USER } from "./test-util";

describe("SSE", () => {
  it("delivers a change event to a connected client after a write", async () => {
    const { app, events, login } = await setupApp();
    const { cookie } = await login();

    const streamRes = await app.request("/api/v1/events", {
      headers: { Cookie: cookie, "Accept-Encoding": "gzip" },
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    expect(streamRes.headers.get("content-encoding")).toBeNull();
    expect(streamRes.headers.get("cache-control")).toBe("no-cache");
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error("expected an SSE stream body");

    try {
      const write = await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: "Events" }));
      expect(write.status).toBe(201);

      const decoder = new TextDecoder();
      let received = "";
      while (!received.includes('"entity":"board"')) {
        const { value, done } = await reader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
      expect(received).toContain('"entity":"board"');
      expect(received).toContain('"action":"created"');
    } finally {
      await reader.cancel();
    }
    await streamsClosed(events);
  });

  it("tags change events with a valid client origin and omits it otherwise", async () => {
    const { app, events, login } = await setupApp();
    const { cookie } = await login();
    const observed: { origin?: string }[] = [];
    const unsubscribe = events.subscribe((event) => {
      if (!("type" in event) && event.entity === "board") observed.push(event);
    });

    const createBoardWith = (name: string, clientId?: string) =>
      app.request("/api/v1/boards", {
        method: "POST",
        headers: {
          Cookie: cookie,
          "X-Taskboard": "1",
          "Content-Type": "application/json",
          ...(clientId !== undefined ? { "X-Taskboard-Client": clientId } : {}),
        },
        body: JSON.stringify({ name }),
      });

    try {
      expect((await createBoardWith("Valid origin", "tab-1")).status).toBe(201);
      expect(observed.at(-1)?.origin).toBe("tab-1");

      expect((await createBoardWith("No origin")).status).toBe(201);
      expect(observed.at(-1)).not.toHaveProperty("origin");

      expect((await createBoardWith("Bad origin", "not a valid id!")).status).toBe(201);
      expect(observed.at(-1)).not.toHaveProperty("origin");

      expect((await createBoardWith("Too long origin", "a".repeat(65))).status).toBe(201);
      expect(observed.at(-1)).not.toHaveProperty("origin");
    } finally {
      unsubscribe();
    }
  });

  it("closes a token-authenticated SSE stream when that token is revoked", async () => {
    const { app, events, login } = await setupApp();
    const { cookie } = await login();
    const tokenRes = await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "streamer" }));
    const { token, record } = await json<{ token: string; record: { id: string } }>(tokenRes);

    const streamRes = await app.request("/api/v1/events", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error("expected an SSE stream body");

    try {
      const initial = await reader.read();
      expect(initial.done).toBe(false);

      const revoked = await app.request(`/api/v1/tokens/${record.id}`, sessionInit(cookie, "DELETE"));
      expect(revoked.status).toBe(204);

      await readToEnd(reader);
    } finally {
      await reader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });

  it("closes session streams but keeps token streams open after a password change", async () => {
    const { app, events, login } = await setupApp();
    const { cookie } = await login();
    const tokenRes = await app.request("/api/v1/tokens", sessionInit(cookie, "POST", { name: "streamer" }));
    const { token } = await json<{ token: string }>(tokenRes);

    const sessionRes = await app.request("/api/v1/events", { headers: { Cookie: cookie } });
    const tokenStreamRes = await app.request("/api/v1/events", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sessionReader = sessionRes.body?.getReader();
    const tokenReader = tokenStreamRes.body?.getReader();
    if (!sessionReader || !tokenReader) throw new Error("expected SSE stream bodies");

    try {
      expect(sessionRes.status).toBe(200);
      expect(tokenStreamRes.status).toBe(200);
      expect((await sessionReader.read()).done).toBe(false);
      expect((await tokenReader.read()).done).toBe(false);

      const changed = await app.request(
        "/api/v1/auth/password",
        sessionInit(cookie, "POST", { current: TEST_USER.password, next: "new correct horse" }),
      );
      expect(changed.status).toBe(200);

      await readToEnd(sessionReader);

      const write = await app.request("/api/v1/boards", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "After password" }),
      });
      expect(write.status).toBe(201);

      const decoder = new TextDecoder();
      let received = "";
      while (!received.includes('"entity":"board"')) {
        const { value, done } = await tokenReader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
      expect(received).toContain('"entity":"board"');
      expect(received).toContain('"action":"created"');
    } finally {
      await sessionReader.cancel().catch(() => {});
      await tokenReader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });

  it("closes only the changing account's session streams on password change", async () => {
    const { app, events, login, db } = await setupApp();
    const { cookie: alexCookie } = await login();
    await addAccount(db, "blair", "blair password");
    const { cookie: blairCookie } = await login("blair", "blair password");

    const alexStream = await app.request("/api/v1/events", { headers: { Cookie: alexCookie } });
    const blairStream = await app.request("/api/v1/events", { headers: { Cookie: blairCookie } });
    const alexReader = alexStream.body?.getReader();
    const blairReader = blairStream.body?.getReader();
    if (!alexReader || !blairReader) throw new Error("expected SSE stream bodies");

    try {
      expect((await alexReader.read()).done).toBe(false);
      expect((await blairReader.read()).done).toBe(false);

      const changed = await app.request(
        "/api/v1/auth/password",
        sessionInit(alexCookie, "POST", { current: TEST_USER.password, next: "new correct horse" }),
      );
      expect(changed.status).toBe(200);
      const newAlexCookie = (changed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      await readToEnd(alexReader);

      // Blair's session and stream keep working.
      expect((await app.request("/api/v1/auth/me", { headers: { Cookie: blairCookie } })).status).toBe(200);
      const write = await app.request(
        "/api/v1/boards",
        sessionInit(blairCookie, "POST", { name: "Still connected" }),
      );
      expect(write.status).toBe(201);
      const decoder = new TextDecoder();
      let received = "";
      while (!received.includes('"entity":"board"')) {
        const { value, done } = await blairReader.read();
        if (done) break;
        received += decoder.decode(value, { stream: true });
      }
      expect(received).toContain('"entity":"board"');

      // The new session from the password change works.
      expect((await app.request("/api/v1/auth/me", { headers: { Cookie: newAlexCookie } })).status).toBe(200);
    } finally {
      await alexReader.cancel().catch(() => {});
      await blairReader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });

  it("does not crash when the client disconnects and later writes occur", async () => {
    const { app, events, login } = await setupApp();
    const { cookie } = await login();

    const streamRes = await app.request("/api/v1/events", {
      headers: { Cookie: cookie },
    });
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error("expected an SSE stream body");
    await reader.read();
    await reader.cancel().catch(() => {});

    for (let i = 0; i < 5; i++) {
      const write = await app.request("/api/v1/boards", sessionInit(cookie, "POST", { name: `Events ${i}` }));
      expect(write.status).toBe(201);
    }
    await streamsClosed(events);
  });
});
