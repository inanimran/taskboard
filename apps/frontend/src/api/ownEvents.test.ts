import type { TaskboardEvent } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { expectReorder, isOwnEcho } from "./ownEvents";

const event = (action: string, origin?: string, id = "t1"): TaskboardEvent => ({
  entity: "task",
  id,
  boardId: "b1",
  action,
  ...(origin ? { origin } : {}),
});

describe("isOwnEcho", () => {
  it("matches only events this client caused", () => {
    expect(isOwnEcho(event("updated", "me"), "me")).toBe(true);
    expect(isOwnEcho(event("updated", "other-tab"), "me")).toBe(false);
    // The CLI, MCP and scheduled work send no client id.
    expect(isOwnEcho(event("updated"), "me")).toBe(false);
  });

  it("lets a renumbering through unless this client reordered those tasks", () => {
    expect(isOwnEcho(event("reordered", "me", "sibling"), "me")).toBe(false);
    expectReorder(["sub"]);
    expect(isOwnEcho(event("reordered", "me", "sub"), "me")).toBe(true);
    expect(isOwnEcho(event("reordered", "me", "sub"), "me")).toBe(false);
  });
});
