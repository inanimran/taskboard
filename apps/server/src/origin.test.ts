import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, expect, it } from "vitest";
import type { createApp } from "./app";
import { requestOrigin } from "./auth";
import { json, sessionInit, setupApp } from "./test-util";

function appFetch(app: Awaited<ReturnType<typeof createApp>>): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === "string" ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    return app.request(`${url.pathname}${url.search}`, init);
  };
}

async function createTask(app: Awaited<ReturnType<typeof createApp>>, cookie: string) {
  const board = await json<{ id: string }>(
    await app.request("/api/v1/workspaces/main/boards", sessionInit(cookie, "POST", { name: "Board" })),
  );
  const task = await json<{ identifier: string }>(
    await app.request(
      "/api/v1/workspaces/main/tasks",
      sessionInit(cookie, "POST", { title: "Task", boardId: board.id }),
    ),
  );
  return { board, task };
}

describe("request origin", () => {
  it("uses only a trusted proxy protocol with an accepted value", () => {
    const url = "http://tasks.example:4820/api/v1/workspaces/main/tasks";
    const headers = (value: string) => new Headers({ "x-forwarded-proto": value });
    expect(requestOrigin(url, headers("https"), 0)).toBe("http://tasks.example:4820");
    expect(requestOrigin(url, headers("https"), 1)).toBe("https://tasks.example:4820");
    expect(requestOrigin(url, headers("http, https"), 1)).toBe("https://tasks.example:4820");
    expect(requestOrigin(url, headers("https, http"), 1)).toBe("http://tasks.example:4820");
    expect(requestOrigin(url, headers("javascript"), 1)).toBe("http://tasks.example:4820");
    expect(requestOrigin(url, headers("https, http"), 2)).toBe("https://tasks.example:4820");
    expect(
      requestOrigin(
        url,
        new Headers({ "x-forwarded-proto": "https", "x-forwarded-host": "evil.example" }),
        1,
      ),
    ).toBe("https://tasks.example:4820");
  });

  it("builds the agent prompt link from the proxy protocol only when trusted", async () => {
    const trusted = await setupApp({ trustProxy: 1 });
    const trustedLogin = await trusted.login();
    const trustedTask = await createTask(trusted.app, trustedLogin.cookie);
    const https = await json<{ prompt: string }>(
      await trusted.app.request(`/api/v1/workspaces/main/tasks/${trustedTask.task.identifier}/agent-prompt`, {
        headers: { Cookie: trustedLogin.cookie, "X-Forwarded-Proto": "https" },
      }),
    );
    expect(https.prompt).toContain(`https://localhost/main/boards/${trustedTask.board.id}?task=`);

    const untrusted = await setupApp();
    const untrustedLogin = await untrusted.login();
    const untrustedTask = await createTask(untrusted.app, untrustedLogin.cookie);
    const http = await json<{ prompt: string }>(
      await untrusted.app.request(
        `/api/v1/workspaces/main/tasks/${untrustedTask.task.identifier}/agent-prompt`,
        {
          headers: { Cookie: untrustedLogin.cookie, "X-Forwarded-Proto": "https" },
        },
      ),
    );
    expect(http.prompt).toContain(`http://localhost/main/boards/${untrustedTask.board.id}?task=`);
  });

  it("builds the MCP agent prompt link with the trusted proxy protocol", async () => {
    const { app, login } = await setupApp({ trustProxy: 1 });
    const { cookie } = await login();
    const { task } = await createTask(app, cookie);
    const { token } = await json<{ token: string }>(
      await app.request("/api/v1/workspaces/main/tokens", sessionInit(cookie, "POST", { name: "Agent" })),
    );
    const transport = new StreamableHTTPClientTransport(new URL("http://taskboard.test/mcp"), {
      requestInit: {
        headers: { Authorization: `Bearer ${token}`, "X-Forwarded-Proto": "https" },
      },
      fetch: appFetch(app),
    });
    const client = new Client({ name: "taskboard-test", version: "0.0.0" });
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: "get_agent_prompt",
        arguments: { task: task.identifier },
      });
      const content = (result as { content?: { type?: string; text?: string }[] }).content;
      const text = content?.[0]?.text ?? "";
      expect(text).toContain("https://localhost/main/boards/");
    } finally {
      await client.close();
    }
  });
});
