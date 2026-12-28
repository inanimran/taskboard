import { describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, databaseUrlFromEnv, loadConfig, migrationsDirFromEnv } from "./index";

const DB = "postgres://taskboard:taskboard@127.0.0.1:5440/taskboard";

describe("APP_NAME", () => {
  it("defaults, trims, strips matching quotes and rejects long names", () => {
    expect(loadConfig({ DATABASE_URL: DB }).appName).toBe(DEFAULT_APP_NAME);
    expect(loadConfig({ DATABASE_URL: DB, APP_NAME: '  "My Tasks"  ' }).appName).toBe("My Tasks");
    expect(loadConfig({ DATABASE_URL: DB, APP_NAME: "'Home & Co'" }).appName).toBe("Home & Co");
    expect(loadConfig({ DATABASE_URL: DB, APP_NAME: '""' }).appName).toBe(DEFAULT_APP_NAME);
    expect(loadConfig({ DATABASE_URL: DB, APP_NAME: '"unpaired' }).appName).toBe('"unpaired');
    expect(() => loadConfig({ DATABASE_URL: DB, APP_NAME: "x".repeat(41) })).toThrow(/APP_NAME.*40/);
  });
});

describe("DATABASE_URL", () => {
  it("requires a postgres address and explains what is needed without echoing it", () => {
    for (const env of [{}, { DATABASE_URL: "" }, { DATABASE_URL: "   " }]) {
      expect(() => loadConfig(env)).toThrow(
        /DATABASE_URL: needs a Postgres address such as postgres:\/\/user:password@host:5432\/taskboard/,
      );
      expect(() => loadConfig(env)).toThrow(/Versions up to 0\.0\.7 used SQLite and need a new setup/);
      expect(() => loadConfig(env)).toThrow(/install guide/);
    }
    for (const value of [
      "mysql://user:secret-pass@host:3306/taskboard",
      "not a url secret-pass",
      "postgres://user:secret-pass@",
      "http://user:secret-pass@host/taskboard",
    ]) {
      let message = "";
      try {
        loadConfig({ DATABASE_URL: value });
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message).toMatch(
        /DATABASE_URL: must be a Postgres address such as postgres:\/\/user:password@host:5432\/taskboard/,
      );
      expect(message).not.toContain("secret-pass");
    }
  });

  it("accepts postgres and postgresql addresses and trims surrounding spaces", () => {
    expect(loadConfig({ DATABASE_URL: DB }).databaseUrl).toBe(DB);
    expect(loadConfig({ DATABASE_URL: `  ${DB}  ` }).databaseUrl).toBe(DB);
    expect(loadConfig({ DATABASE_URL: "postgresql://u:p@db.example:5432/tb" }).databaseUrl).toBe(
      "postgresql://u:p@db.example:5432/tb",
    );
    expect(databaseUrlFromEnv({ DATABASE_URL: DB })).toBe(DB);
    expect(databaseUrlFromEnv({ DATABASE_URL: "postgresql://u:p@db/tb" })).toBe("postgresql://u:p@db/tb");
  });

  it("reports the same clear messages from databaseUrlFromEnv", () => {
    expect(() => databaseUrlFromEnv({})).toThrow(/DATABASE_URL: needs a Postgres address such as postgres:/);
    expect(() =>
      databaseUrlFromEnv({ DATABASE_URL: "mysql://user:secret-pass@host/secret-pass.db" }),
    ).toThrow(/DATABASE_URL: must be a Postgres address such as postgres:/);
    try {
      databaseUrlFromEnv({ DATABASE_URL: "mysql://user:secret-pass@host/secret-pass.db" });
    } catch (err) {
      expect(String(err)).not.toContain("secret-pass");
    }
  });
});

describe("directory settings", () => {
  it("refuses spaces around folder paths instead of trimming them", () => {
    expect(() => loadConfig({ DATABASE_URL: DB, MIGRATIONS_DIR: " drizzle " })).toThrow(
      /MIGRATIONS_DIR.*spaces/,
    );
    expect(() => migrationsDirFromEnv({ MIGRATIONS_DIR: " drizzle " })).toThrow(/MIGRATIONS_DIR.*spaces/);
    expect(() => migrationsDirFromEnv({ MIGRATIONS_DIR: "/drizzle\t" })).toThrow(/MIGRATIONS_DIR.*spaces/);
  });

  it("defaults empty or blank MIGRATIONS_DIR paths in the helper", () => {
    expect(loadConfig({ DATABASE_URL: DB, MIGRATIONS_DIR: "" }).migrationsDir).toBeUndefined();
    expect(migrationsDirFromEnv({})).toBeUndefined();
    expect(migrationsDirFromEnv({ MIGRATIONS_DIR: "" })).toBeUndefined();
    expect(migrationsDirFromEnv({ MIGRATIONS_DIR: "   " })).toBeUndefined();
    expect(migrationsDirFromEnv({ MIGRATIONS_DIR: "/a folder/drizzle" })).toBe("/a folder/drizzle");
  });
});

describe("number settings", () => {
  it("treats only-spaces values as not set", () => {
    expect(loadConfig({ DATABASE_URL: DB, PORT: "   " }).port).toBe(4820);
    expect(loadConfig({ DATABASE_URL: DB, TRUST_PROXY: "   " }).trustProxy).toBe(0);
  });
});

describe("log settings", () => {
  it("defaults to info and text, and treats blank as unset", () => {
    expect(loadConfig({ DATABASE_URL: DB })).toMatchObject({ logLevel: "info", logFormat: "text" });
    expect(loadConfig({ DATABASE_URL: DB, LOG_LEVEL: "", LOG_FORMAT: "   " })).toMatchObject({
      logLevel: "info",
      logFormat: "text",
    });
  });

  it("accepts each level and format", () => {
    for (const level of ["debug", "info", "warn", "error"] as const) {
      expect(loadConfig({ DATABASE_URL: DB, LOG_LEVEL: level }).logLevel).toBe(level);
    }
    for (const format of ["text", "json"] as const) {
      expect(loadConfig({ DATABASE_URL: DB, LOG_FORMAT: format }).logFormat).toBe(format);
    }
  });

  it("refuses other values", () => {
    expect(() => loadConfig({ DATABASE_URL: DB, LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
    expect(() => loadConfig({ DATABASE_URL: DB, LOG_FORMAT: "pretty" })).toThrow(/LOG_FORMAT/);
  });
});

describe("CORS_ORIGIN", () => {
  it("accepts one http or https origin and drops a trailing slash", () => {
    expect(loadConfig({ DATABASE_URL: DB, CORS_ORIGIN: "" }).corsOrigin).toBeUndefined();
    expect(loadConfig({ DATABASE_URL: DB }).corsOrigin).toBeUndefined();
    expect(loadConfig({ DATABASE_URL: DB, CORS_ORIGIN: "http://localhost:4830/" }).corsOrigin).toBe(
      "http://localhost:4830",
    );
    expect(loadConfig({ DATABASE_URL: DB, CORS_ORIGIN: "https://tasks.example.com" }).corsOrigin).toBe(
      "https://tasks.example.com",
    );
  });

  it("refuses a list, a path or another scheme with an example in the message", () => {
    for (const value of [
      "https://one.example, https://two.example",
      "https://one.example https://two.example",
      "https://tasks.example.com/app",
      "ftp://tasks.example.com",
      "not a url",
    ]) {
      expect(() => loadConfig({ DATABASE_URL: DB, CORS_ORIGIN: value })).toThrow(
        /CORS_ORIGIN.*for example http:\/\/localhost:4830/,
      );
    }
  });
});
