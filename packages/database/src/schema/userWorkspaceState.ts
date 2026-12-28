import { bigint, pgTable as t, text } from "drizzle-orm/pg-core";
import { boards } from "./boards";
import { updatedAt } from "./columns";
import { timestamp } from "./timestamps";
import { users } from "./users";

/** One person's place in the shared workspace: their default board and how far they have seen changes. */
export const userWorkspaceState = t("user_workspace_state", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  defaultBoardId: text("default_board_id").references(() => boards.id, { onDelete: "set null" }),
  agentSeenAt: timestamp("agent_seen_at"),
  agentSeenSeq: bigint("agent_seen_seq", { mode: "number" }),
  updatedAt: updatedAt(),
});
