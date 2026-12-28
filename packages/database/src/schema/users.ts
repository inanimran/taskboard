import { sql } from "drizzle-orm";
import { check, pgTable as t, text, uniqueIndex } from "drizzle-orm/pg-core";
import { createdAt, timestamp } from "./timestamps";

export type UserRole = "owner" | "admin" | "member";

export const users = t(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").$type<UserRole>().notNull().default("member"),
    disabledAt: timestamp("disabled_at"),
    /** Latest authenticated activity, kept on the account so it survives session deletion. */
    lastActiveAt: timestamp("last_active_at"),
    createdAt: createdAt(),
  },
  (tbl) => [
    uniqueIndex("users_username_unique").on(sql`lower(${tbl.username})`),
    uniqueIndex("users_email_unique").on(sql`lower(${tbl.email})`),
    uniqueIndex("users_owner_unique").on(tbl.role).where(sql`${tbl.role} = 'owner'`),
    check("users_role_check", sql`${tbl.role} in ('owner', 'admin', 'member')`),
  ],
);
