import type { ChangeEvent } from "@taskboard/core";
import { describe, expect, it } from "vitest";
import type { ServerEvent } from "./events";
import {
  addAccount,
  json,
  readToEnd,
  sessionInit,
  setupApp,
  setupSetupApp,
  streamsClosed,
  TEST_USER,
} from "./test-util";

function sessionInitWithOrigin(cookie: string, method: string, body: unknown, origin: string): RequestInit {
  return {
    ...sessionInit(cookie, method, body),
    headers: {
      ...(sessionInit(cookie, method, body).headers as Record<string, string>),
      "X-Taskboard-Client": origin,
    },
  };
}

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

  it("closes all of a disabled user's session and key streams at once", async () => {
    const { app, events, db, login } = await setupApp();
    const { cookie: adminCookie } = await login();
    const blair = await addAccount(db, "blair", "blair password");
    const { cookie: blairCookie } = await login("blair", "blair password");
    const tokenRes = await app.request(
      "/api/v1/tokens",
      sessionInit(blairCookie, "POST", { name: "streamer" }),
    );
    const { token } = await json<{ token: string }>(tokenRes);
    const sessionRes = await app.request("/api/v1/events", { headers: { Cookie: blairCookie } });
    const tokenResStream = await app.request("/api/v1/events", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sessionReader = sessionRes.body?.getReader();
    const tokenReader = tokenResStream.body?.getReader();
    if (!sessionReader || !tokenReader) throw new Error("expected SSE stream bodies");
    try {
      expect((await sessionReader.read()).done).toBe(false);
      expect((await tokenReader.read()).done).toBe(false);
      const disabled = await app.request(
        `/api/v1/users/${blair.id}`,
        sessionInit(adminCookie, "PATCH", { disabled: true }),
      );
      expect(disabled.status).toBe(200);
      const closed = async (reader: ReadableStreamDefaultReader<Uint8Array>) =>
        await Promise.race([
          readToEnd(reader).then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1000)),
        ]);
      expect(await closed(sessionReader)).toBe(true);
      expect(await closed(tokenReader)).toBe(true);
    } finally {
      await sessionReader.cancel().catch(() => {});
      await tokenReader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });
  it("tags user events with origin and sends id-only link and key events to managers and key owners", async () => {
    const { app, events, db, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    const admin = await addAccount(db, "admin", "admin password", { role: "admin" });
    const member = await addAccount(db, "member", "member password", { role: "member" });
    const { cookie: memberCookie } = await login("member", "member password");
    expect(admin.role).toBe("admin");
    const observed: Array<{ event: ChangeEvent; audience?: ReturnType<typeof events.audienceOf> }> = [];
    const invalidations: unknown[] = [];
    const unsubscribe = events.subscribe((event) => {
      if ("type" in event) {
        if (event.type === "invalidate") invalidations.push(event);
        return;
      }
      if (event.entity === "user" || event.entity === "user_link" || event.entity === "token") {
        observed.push({ event: event as ChangeEvent, audience: events.audienceOf(event) });
      }
    });
    try {
      const linkRes = await app.request(
        "/api/v1/users/links",
        sessionInitWithOrigin(ownerCookie, "POST", { kind: "invite", role: "member" }, "tab-origin"),
      );
      expect(linkRes.status).toBe(201);
      const link = await json<{ link: { id: string }; path: string }>(linkRes);
      const linkEvent = observed.find((item) => item.event.entity === "user_link");
      expect(linkEvent?.event).toEqual({
        entity: "user_link",
        id: link.link.id,
        boardId: null,
        action: "created",
        origin: "tab-origin",
      });
      expect(linkEvent?.audience).toEqual({ roles: ["owner", "admin"] });

      const patchRes = await app.request(
        `/api/v1/users/${member.id}`,
        sessionInitWithOrigin(ownerCookie, "PATCH", { username: "member2" }, "tab-origin"),
      );
      expect(patchRes.status).toBe(200);
      const userEvent = observed.filter((item) => item.event.entity === "user").at(-1);
      expect(userEvent?.event).toMatchObject({
        entity: "user",
        id: member.id,
        action: "updated",
        origin: "tab-origin",
      });

      const tokenRes = await app.request(
        "/api/v1/tokens",
        sessionInitWithOrigin(memberCookie, "POST", { name: "member key" }, "tab-origin"),
      );
      expect(tokenRes.status).toBe(201);
      const token = await json<{ token: string; record: { id: string } }>(tokenRes);
      const tokenEvent = observed.filter((item) => item.event.entity === "token").at(-1);
      expect(tokenEvent?.event).toEqual({
        entity: "token",
        id: token.record.id,
        boardId: null,
        action: "created",
        origin: "tab-origin",
      });
      expect(tokenEvent?.audience).toEqual({ roles: ["owner", "admin"], userIds: [member.id] });

      const revokeRes = await app.request(
        `/api/v1/tokens/${token.record.id}`,
        sessionInitWithOrigin(ownerCookie, "DELETE", undefined, "tab-origin"),
      );
      expect(revokeRes.status).toBe(204);
      const revokedEvent = observed.filter((item) => item.event.entity === "token").at(-1);
      expect(revokedEvent?.event).toMatchObject({
        entity: "token",
        id: token.record.id,
        action: "revoked",
        origin: "tab-origin",
      });
      expect(revokedEvent?.audience).toEqual({ roles: ["owner", "admin"], userIds: [member.id] });
      expect(invalidations).toContainEqual({
        type: "invalidate",
        auth: { kind: "token", tokenId: token.record.id, userId: member.id },
      });

      const revokeLink = await app.request(
        `/api/v1/users/links/${link.link.id}`,
        sessionInitWithOrigin(ownerCookie, "DELETE", undefined, "tab-origin"),
      );
      expect(revokeLink.status).toBe(204);
      const revokedLink = observed.filter((item) => item.event.entity === "user_link").at(-1);
      expect(revokedLink?.event).toMatchObject({
        entity: "user_link",
        id: link.link.id,
        action: "revoked",
        origin: "tab-origin",
      });
      expect(revokedLink?.audience).toEqual({ roles: ["owner", "admin"] });
    } finally {
      unsubscribe();
    }
  });

  it("tags the setup user event with the request origin", async () => {
    const { app, events } = await setupSetupApp({ setupCode: "ABCD-EFGH" });
    const observed: ServerEvent[] = [];
    const unsubscribe = events.subscribe((event) => {
      if (!("type" in event) && event.entity === "user") observed.push(event);
    });
    try {
      const res = await app.request("/api/v1/auth/setup", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          "X-Taskboard-Client": "setup-tab",
        },
        body: JSON.stringify({
          code: "ABCD-EFGH",
          username: "owner",
          email: "owner@example.com",
          password: "correct horse",
        }),
      });
      expect(res.status).toBe(200);
      expect(observed).toHaveLength(1);
      expect(observed[0]).toMatchObject({ entity: "user", action: "created", origin: "setup-tab" });
    } finally {
      unsubscribe();
    }
  });

  it("ends the old cookie session and closes its stream on sign-in and link accept", async () => {
    const { app, events, login } = await setupApp();
    const { cookie: oldCookie } = await login();
    const oldStream = await app.request("/api/v1/events", { headers: { Cookie: oldCookie } });
    const oldReader = oldStream.body?.getReader();
    if (!oldReader) throw new Error("expected an SSE stream body");
    try {
      expect((await oldReader.read()).done).toBe(false);
      const relogin = await app.request("/api/v1/auth/login", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Taskboard": "1",
          Cookie: oldCookie,
        },
        body: JSON.stringify({ username: TEST_USER.username, password: TEST_USER.password }),
      });
      expect(relogin.status).toBe(200);
      const newCookie = (relogin.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      expect(newCookie).not.toBe(oldCookie);
      await readToEnd(oldReader);
      expect((await app.request("/api/v1/auth/me", { headers: { Cookie: oldCookie } })).status).toBe(401);
      expect((await app.request("/api/v1/auth/me", { headers: { Cookie: newCookie } })).status).toBe(200);

      const linkStream = await app.request("/api/v1/events", { headers: { Cookie: newCookie } });
      const linkReader = linkStream.body?.getReader();
      if (!linkReader) throw new Error("expected an SSE stream body");
      try {
        expect((await linkReader.read()).done).toBe(false);
        const linkRes = await app.request(
          "/api/v1/users/links",
          sessionInit(newCookie, "POST", {
            kind: "invite",
            role: "member",
          }),
        );
        expect(linkRes.status).toBe(201);
        const link = await json<{ path: string }>(linkRes);
        const token = link.path.slice(link.path.indexOf("#") + 1);
        const accepted = await app.request("/api/v1/auth/link/accept", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Taskboard": "1",
            Cookie: newCookie,
          },
          body: JSON.stringify({
            token,
            username: "newbie",
            email: "newbie@example.com",
            password: "correct horse",
          }),
        });
        expect(accepted.status).toBe(200);
        const acceptedCookie = (accepted.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
        await readToEnd(linkReader);
        expect((await app.request("/api/v1/auth/me", { headers: { Cookie: newCookie } })).status).toBe(401);
        expect((await app.request("/api/v1/auth/me", { headers: { Cookie: acceptedCookie } })).status).toBe(
          200,
        );
      } finally {
        await linkReader.cancel().catch(() => {});
      }
    } finally {
      await oldReader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });
});
