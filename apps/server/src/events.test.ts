import type { ChangeEvent } from "@taskboard/core";
import * as schema from "@taskboard/database/schema";
import { updateUserAdmin } from "@taskboard/platform";
import { describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "./events";
import {
  addAccount,
  json,
  linkRequest,
  type NewLink,
  readToEnd,
  sessionInit,
  setupApp,
  setupSetupApp,
  streamsClosed,
  TEST_USER,
  workspaceIdOf,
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

    const streamRes = await app.request("/api/v1/workspaces/main/events", {
      headers: { Cookie: cookie, "Accept-Encoding": "gzip" },
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");
    expect(streamRes.headers.get("content-encoding")).toBeNull();
    expect(streamRes.headers.get("cache-control")).toBe("no-store");
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error("expected an SSE stream body");

    try {
      const write = await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: "Events" }),
      );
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
      app.request("/api/v1/workspaces/main/boards", {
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
    const tokenRes = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "streamer" }),
    );
    const { token, record } = await json<{ token: string; record: { id: string } }>(tokenRes);

    const streamRes = await app.request("/api/v1/workspaces/main/events", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error("expected an SSE stream body");

    try {
      const initial = await reader.read();
      expect(initial.done).toBe(false);

      const revoked = await app.request(
        `/api/v1/workspaces/main/tokens/${record.id}`,
        sessionInit(cookie, "DELETE"),
      );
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
    const tokenRes = await app.request(
      "/api/v1/workspaces/main/tokens",
      sessionInit(cookie, "POST", { name: "streamer" }),
    );
    const { token } = await json<{ token: string }>(tokenRes);

    const sessionRes = await app.request("/api/v1/workspaces/main/events", { headers: { Cookie: cookie } });
    const tokenStreamRes = await app.request("/api/v1/workspaces/main/events", {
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

      const write = await app.request("/api/v1/workspaces/main/boards", {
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

    const alexStream = await app.request("/api/v1/workspaces/main/events", {
      headers: { Cookie: alexCookie },
    });
    const blairStream = await app.request("/api/v1/workspaces/main/events", {
      headers: { Cookie: blairCookie },
    });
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
        "/api/v1/workspaces/main/boards",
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

    const streamRes = await app.request("/api/v1/workspaces/main/events", {
      headers: { Cookie: cookie },
    });
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error("expected an SSE stream body");
    await reader.read();
    await reader.cancel().catch(() => {});

    for (let i = 0; i < 5; i++) {
      const write = await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(cookie, "POST", { name: `Events ${i}` }),
      );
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
      "/api/v1/workspaces/main/tokens",
      sessionInit(blairCookie, "POST", { name: "streamer" }),
    );
    const { token } = await json<{ token: string }>(tokenRes);
    const sessionRes = await app.request("/api/v1/workspaces/main/events", {
      headers: { Cookie: blairCookie },
    });
    const tokenResStream = await app.request("/api/v1/workspaces/main/events", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const sessionReader = sessionRes.body?.getReader();
    const tokenReader = tokenResStream.body?.getReader();
    if (!sessionReader || !tokenReader) throw new Error("expected SSE stream bodies");
    try {
      expect((await sessionReader.read()).done).toBe(false);
      expect((await tokenReader.read()).done).toBe(false);
      const disabled = await app.request(
        `/api/v1/server/accounts/${blair.id}`,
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
    const workspaceId = await workspaceIdOf(db);
    const { cookie: ownerCookie } = await login();
    const admin = await addAccount(db, "admin", "admin password", { role: "admin" });
    const member = await addAccount(db, "member", "member password", { role: "member" });
    const { cookie: memberCookie } = await login("member", "member password");
    expect(admin.role).toBe("admin");
    const observed: Array<{ event: ChangeEvent; audience?: ReturnType<typeof events.audiencesOf> }> = [];
    const invalidations: unknown[] = [];
    const unsubscribe = events.subscribe((event) => {
      if ("type" in event) {
        if (event.type === "invalidate") invalidations.push(event);
        return;
      }
      if (event.entity === "user" || event.entity === "user_link" || event.entity === "token") {
        observed.push({ event: event as ChangeEvent, audience: events.audiencesOf(event) });
      }
    });
    try {
      const linkRes = await app.request(
        "/api/v1/workspaces/main/invites",
        sessionInitWithOrigin(ownerCookie, "POST", { role: "member" }, "tab-origin"),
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
      expect(linkEvent?.audience).toEqual([
        {
          workspaceIds: [workspaceId],
          roles: ["owner", "admin"],
          sessionsOnly: true,
        },
      ]);

      const patchRes = await app.request(
        `/api/v1/server/accounts/${member.id}`,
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
        "/api/v1/workspaces/main/tokens",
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
      expect(tokenEvent?.audience).toEqual([
        {
          workspaceIds: [workspaceId],
          roles: ["owner", "admin"],
          userIds: [member.id],
          sessionsOnly: true,
        },
      ]);

      const revokeRes = await app.request(
        `/api/v1/workspaces/main/tokens/${token.record.id}`,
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
      expect(revokedEvent?.audience).toEqual([
        {
          workspaceIds: [workspaceId],
          roles: ["owner", "admin"],
          userIds: [member.id],
          sessionsOnly: true,
        },
      ]);
      expect(invalidations).toContainEqual({
        type: "invalidate",
        auth: { kind: "token", tokenId: token.record.id, userId: member.id },
      });

      const revokeLink = await app.request(
        `/api/v1/workspaces/main/invites/${link.link.id}`,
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
      expect(revokedLink?.audience).toEqual([
        {
          workspaceIds: [workspaceId],
          roles: ["owner", "admin"],
          sessionsOnly: true,
        },
      ]);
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
          username: "root",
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

  it("delivers personal changes only to that person's streams and shared changes to all", async () => {
    const { app, events, db, login } = await setupApp();
    const { cookie: alexCookie } = await login();
    await addAccount(db, "blair", "blair password");
    const { cookie: blairCookie } = await login("blair", "blair password");
    const board = await json<{ id: string }>(
      await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(alexCookie, "POST", { name: "Personal" }),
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

    const alexReader = await openStream(alexCookie);
    const blairReader = await openStream(blairCookie);
    try {
      expect(
        (
          await app.request(
            `/api/v1/workspaces/main/boards/${board.id}`,
            sessionInit(alexCookie, "PATCH", { starred: true }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            "/api/v1/settings",
            sessionInit(alexCookie, "PATCH", { timezone: "Europe/Berlin" }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            "/api/v1/workspaces/main/agent-changes/seen",
            sessionInit(alexCookie, "POST", { at: new Date().toISOString() }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            `/api/v1/workspaces/main/boards/${board.id}/default`,
            sessionInit(alexCookie, "POST"),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            "/api/v1/workspaces/main/settings",
            sessionInit(alexCookie, "PATCH", { shared: { timezone: "Asia/Tokyo" } }),
          )
        ).status,
      ).toBe(200);

      const alexText = await readUntil(alexReader, '"id":"shared"');
      expect(alexText).toContain('"id":"personal"');
      expect(alexText).toContain('"id":"agentSeenAt"');
      expect(alexText).toContain('"entity":"board"');
      expect(alexText).toContain('"id":"shared"');

      const blairText = await readUntil(blairReader, '"id":"shared"');
      expect(blairText).toContain('"id":"shared"');
      expect(blairText).not.toContain('"id":"personal"');
      expect(blairText).not.toContain('"id":"agentSeenAt"');
      expect(blairText).not.toContain('"entity":"board"');
    } finally {
      await alexReader.cancel().catch(() => {});
      await blairReader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });

  it("asks the database only for streams that may receive an event", async () => {
    const { app, events, db, login, user } = await setupApp();
    const other = await addAccount(db, "other", "other password");
    const { cookie } = await login();
    const { cookie: otherCookie } = await login("other", "other password");
    const readers = [];
    for (const headers of [{ Cookie: cookie }, { Cookie: cookie }, { Cookie: otherCookie }]) {
      const reader = (await app.request("/api/v1/workspaces/main/events", { headers })).body?.getReader();
      if (!reader) throw new Error("expected an SSE stream body");
      await reader.read();
      readers.push(reader);
    }
    // Each stream has looked once more whether it may be open before anything else goes through it.
    events.publish(
      { entity: "board", id: "first", boardId: null, action: "updated" },
      { workspaceIds: [await workspaceIdOf(db)] },
    );
    for (const reader of readers) {
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('"id":"first"');
    }
    const select = vi.spyOn(db, "select");
    const event = { entity: "setting", id: "personal", boardId: null, action: "updated" } as const;
    try {
      const received = readers[2]?.read();
      events.publish({ ...event }, { userIds: [other.id], sessionsOnly: true });
      expect(new TextDecoder().decode((await received)?.value)).toContain('"id":"personal"');
      expect(select).toHaveBeenCalledTimes(1);

      // The one named is still checked against the account as it is now.
      await updateUserAdmin(db, other.id, { disabled: true }, { actorId: user.id });
      events.publish({ ...event }, { userIds: [other.id], sessionsOnly: true });
      events.publish({ ...event, id: "shared" }, { workspaceIds: [await workspaceIdOf(db)] });
      expect(new TextDecoder().decode((await readers[2]?.read())?.value)).toContain('"id":"shared"');
    } finally {
      select.mockRestore();
      for (const reader of readers) await reader.cancel();
    }
    await streamsClosed(events);
  });

  it("sends link, token and personal events only to the sessions allowed to see them", async () => {
    const { app, events, db, login } = await setupApp();
    const { cookie: ownerCookie } = await login();
    const admin = await addAccount(db, "admin", "admin password", { role: "admin" });
    const member = await addAccount(db, "member", "member password", { role: "member" });
    const { cookie: adminCookie } = await login("admin", "admin password");
    const { cookie: memberCookie } = await login("member", "member password");

    const createKey = async (cookie: string, name: string) => {
      const res = await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name }));
      expect(res.status).toBe(201);
      return (await json<{ token: string }>(res)).token;
    };
    const ownerKey = await createKey(ownerCookie, "owner-key");
    const adminKey = await createKey(adminCookie, "admin-key");
    const memberKey = await createKey(memberCookie, "member-key");

    const createBoardAsMember = async (name: string) => {
      const res = await app.request(
        "/api/v1/workspaces/main/boards",
        sessionInit(memberCookie, "POST", { name }),
      );
      expect(res.status).toBe(201);
      return await json<{ id: string }>(res);
    };
    const starBoard = await createBoardAsMember("Star board");
    const defaultBoard = await createBoardAsMember("Default board");
    await db
      .update(schema.workspaceMembers)
      .set({ agentSeenAt: "2000-01-01T00:00:00.000Z", agentSeenSeq: 0 });

    const open = async (headers: Record<string, string>) => {
      const res = await app.request("/api/v1/workspaces/main/events", { headers });
      expect(res.status).toBe(200);
      const reader = res.body?.getReader();
      if (!reader) throw new Error("expected an SSE stream body");
      expect((await reader.read()).done).toBe(false);
      return reader;
    };
    const readers = {
      owner: await open({ Cookie: ownerCookie }),
      admin: await open({ Cookie: adminCookie }),
      member: await open({ Cookie: memberCookie }),
      ownerKey: await open({ Authorization: `Bearer ${ownerKey}` }),
      adminKey: await open({ Authorization: `Bearer ${adminKey}` }),
      memberKey: await open({ Authorization: `Bearer ${memberKey}` }),
    };
    const readUntil = async (reader: ReadableStreamDefaultReader<Uint8Array>, needle: string) => {
      const decoder = new TextDecoder();
      let text = "";
      const deadline = Date.now() + 4000;
      while (!text.includes(needle)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error(`timed out waiting for ${needle}; got ${text}`);
        const chunk = await Promise.race([
          reader.read(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
        ]);
        if (!chunk) throw new Error(`timed out waiting for ${needle}; got ${text}`);
        if (chunk.done) throw new Error(`stream ended before ${needle}; got ${text}`);
        text += decoder.decode(chunk.value, { stream: true });
      }
      return text;
    };
    const containsId = (text: string, id: string) => text.includes(`"id":"${id}"`);

    try {
      const createLink = async (cookie: string, link: NewLink) => {
        const [path, body] = linkRequest(link);
        const res = await app.request(path, sessionInit(cookie, "POST", body));
        expect(res.status).toBe(201);
        return (await json<{ link: { id: string } }>(res)).link.id;
      };
      const linkAdmin = await createLink(ownerCookie, { kind: "invite", role: "admin" });
      const linkMember = await createLink(adminCookie, { kind: "invite", role: "member" });
      const resetAdmin = await createLink(ownerCookie, { kind: "reset", userId: admin.id });
      const resetMember = await createLink(adminCookie, { kind: "reset", userId: member.id });

      const createTargetKey = async (cookie: string, name: string) => {
        const res = await app.request(
          "/api/v1/workspaces/main/tokens",
          sessionInit(cookie, "POST", { name }),
        );
        expect(res.status).toBe(201);
        return await json<{ token: string; record: { id: string } }>(res);
      };
      const tokenOwner = await createTargetKey(ownerCookie, "target-owner");
      const tokenAdmin = await createTargetKey(adminCookie, "target-admin");
      const tokenMember = await createTargetKey(memberCookie, "target-member");

      expect(
        (
          await app.request(
            "/api/v1/settings",
            sessionInit(memberCookie, "PATCH", { timezone: "Europe/Berlin" }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            "/api/v1/workspaces/main/agent-changes/seen",
            sessionInit(adminCookie, "POST", { at: new Date().toISOString() }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            `/api/v1/workspaces/main/boards/${starBoard.id}`,
            sessionInit(memberCookie, "PATCH", { starred: true }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            `/api/v1/workspaces/main/boards/${defaultBoard.id}/default`,
            sessionInit(memberCookie, "POST"),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await app.request(
            "/api/v1/workspaces/main/settings",
            sessionInit(ownerCookie, "PATCH", { shared: { timezone: "Africa/Cairo" } }),
          )
        ).status,
      ).toBe(200);

      const texts = {
        owner: await readUntil(readers.owner, '"id":"shared"'),
        admin: await readUntil(readers.admin, '"id":"shared"'),
        member: await readUntil(readers.member, '"id":"shared"'),
        ownerKey: await readUntil(readers.ownerKey, '"id":"shared"'),
        adminKey: await readUntil(readers.adminKey, '"id":"shared"'),
        memberKey: await readUntil(readers.memberKey, '"id":"shared"'),
      };

      const linkIds = [linkAdmin, linkMember, resetAdmin, resetMember];
      const tokenIds = [tokenOwner.record.id, tokenAdmin.record.id, tokenMember.record.id];
      const personalIds = ["personal", "agentSeenAt", starBoard.id, defaultBoard.id];

      // Owner sees every link and key; admins see member-level ones and their own keys.
      for (const id of [...linkIds, ...tokenIds]) expect(containsId(texts.owner, id)).toBe(true);
      for (const id of [linkAdmin, resetAdmin, tokenOwner.record.id]) {
        expect(containsId(texts.admin, id)).toBe(false);
      }
      for (const id of [linkMember, resetMember, tokenAdmin.record.id, tokenMember.record.id]) {
        expect(containsId(texts.admin, id)).toBe(true);
      }
      // Members see their own token and only their own personal events.
      expect(containsId(texts.member, tokenMember.record.id)).toBe(true);
      for (const id of [...linkIds, tokenAdmin.record.id, tokenOwner.record.id]) {
        expect(containsId(texts.member, id)).toBe(false);
      }
      for (const id of ["personal", starBoard.id, defaultBoard.id]) {
        expect(containsId(texts.member, id)).toBe(true);
      }
      expect(containsId(texts.member, "agentSeenAt")).toBe(false);
      // Personal events and link/token events never reach API keys.
      for (const text of [texts.ownerKey, texts.adminKey, texts.memberKey]) {
        for (const id of [...linkIds, ...tokenIds]) expect(containsId(text, id)).toBe(false);
        for (const id of personalIds) expect(containsId(text, id)).toBe(false);
      }
      for (const text of [texts.owner, texts.admin]) {
        expect(containsId(text, "personal")).toBe(false);
        expect(containsId(text, starBoard.id)).toBe(false);
        expect(containsId(text, defaultBoard.id)).toBe(false);
      }
      expect(containsId(texts.admin, "agentSeenAt")).toBe(true);
      expect(containsId(texts.owner, "agentSeenAt")).toBe(false);
    } finally {
      for (const reader of Object.values(readers)) await reader.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });

  it("leaves last_active_at unchanged when an open stream idles", async () => {
    const { app, events, db, login, user } = await setupApp();
    const { cookie } = await login();
    const intervals: Array<() => void> = [];
    const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void) => {
      intervals.push(callback);
      return 0 as unknown as ReturnType<typeof setInterval>;
    }) as typeof setInterval);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const res = await app.request("/api/v1/workspaces/main/events", { headers: { Cookie: cookie } });
      expect(res.status).toBe(200);
      reader = res.body?.getReader();
      if (!reader) throw new Error("expected an SSE stream body");
      for (let i = 0; i < 100 && intervals.length === 0; i++) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(intervals.length).toBeGreaterThan(0);

      const idle = "2001-01-01T00:00:00.000Z";
      await db.update(schema.users).set({ lastActiveAt: idle });
      const heartbeat = intervals[0];
      if (!heartbeat) throw new Error("expected a heartbeat interval");
      heartbeat();

      const decoder = new TextDecoder();
      let text = "";
      const deadline = Date.now() + 4000;
      while (!text.includes(": heartbeat")) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error("timed out waiting for heartbeat");
        const chunk = await Promise.race([
          reader.read(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), remaining)),
        ]);
        if (!chunk) throw new Error("timed out waiting for heartbeat");
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
      expect(text).toContain(": heartbeat");
      const row = (await db.select().from(schema.users)).find((item) => item.id === user.id);
      expect(row?.lastActiveAt).toBe(idle);
    } finally {
      spy.mockRestore();
      await reader?.cancel().catch(() => {});
    }
    await streamsClosed(events);
  });

  it("ends the old cookie session and closes its stream on sign-in and link accept", async () => {
    const { app, events, login } = await setupApp();
    const { cookie: oldCookie } = await login();
    const oldStream = await app.request("/api/v1/workspaces/main/events", { headers: { Cookie: oldCookie } });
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

      const linkStream = await app.request("/api/v1/workspaces/main/events", {
        headers: { Cookie: newCookie },
      });
      const linkReader = linkStream.body?.getReader();
      if (!linkReader) throw new Error("expected an SSE stream body");
      try {
        expect((await linkReader.read()).done).toBe(false);
        const linkRes = await app.request(
          "/api/v1/workspaces/main/invites",
          sessionInit(newCookie, "POST", { role: "member" }),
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
