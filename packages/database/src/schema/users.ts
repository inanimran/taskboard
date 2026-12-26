import { sql } from "drizzle-orm";
import { sqliteTable as t, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { createdAt } from "./columns";

export const users = t(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: createdAt(),
  },
  (tbl) => [uniqueIndex("users_username_unique").on(sql`lower(${tbl.username})`)],
);
