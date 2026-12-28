import { sql } from "drizzle-orm";
import { pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt } from "./timestamps";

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
