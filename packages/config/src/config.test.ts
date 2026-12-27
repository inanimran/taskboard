import { describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, dataDirFromEnv, loadConfig, migrationsDirFromEnv } from "./index";

describe("APP_NAME", () => {
  it("defaults, trims, strips matching quotes and rejects long names", () => {
    expect(loadConfig({}).appName).toBe(DEFAULT_APP_NAME);
    expect(loadConfig({ APP_NAME: '  "My Tasks"  ' }).appName).toBe("My Tasks");
    expect(loadConfig({ APP_NAME: "'Home & Co'" }).appName).toBe("Home & Co");
    expect(loadConfig({ APP_NAME: '""' }).appName).toBe(DEFAULT_APP_NAME);
    expect(loadConfig({ APP_NAME: '"unpaired' }).appName).toBe('"unpaired');
    expect(() => loadConfig({ APP_NAME: "x".repeat(41) })).toThrow(/APP_NAME.*40/);
  });
});

describe("directory settings", () => {
  it("refuses spaces around folder paths instead of trimming them", () => {
    expect(() => loadConfig({ DATA_DIR: " /data " })).toThrow(/DATA_DIR.*spaces/);
    expect(() => loadConfig({ DATA_DIR: "/data " })).toThrow(/DATA_DIR.*spaces/);
    expect(() => loadConfig({ MIGRATIONS_DIR: " drizzle " })).toThrow(/MIGRATIONS_DIR.*spaces/);
    expect(() => dataDirFromEnv({ DATA_DIR: " /data " })).toThrow(/DATA_DIR.*spaces/);
    expect(() => dataDirFromEnv({ DATA_DIR: "/data\t" })).toThrow(/DATA_DIR.*spaces/);
    expect(() => migrationsDirFromEnv({ MIGRATIONS_DIR: " drizzle " })).toThrow(/MIGRATIONS_DIR.*spaces/);
  });

  it("keeps refusing an empty DATA_DIR in loadConfig and defaults empty or blank paths in the helpers", () => {
    expect(() => loadConfig({ DATA_DIR: "" })).toThrow(/DATA_DIR/);
    expect(() => loadConfig({ DATA_DIR: "   " })).toThrow(/DATA_DIR/);
    expect(loadConfig({ MIGRATIONS_DIR: "" }).migrationsDir).toBeUndefined();
    expect(loadConfig({ DATA_DIR: "/a folder/data" }).dataDir).toBe("/a folder/data");

    expect(dataDirFromEnv({})).toBe("./data");
    expect(dataDirFromEnv({ DATA_DIR: "" })).toBe("./data");
    expect(dataDirFromEnv({ DATA_DIR: "   " })).toBe("./data");
    expect(dataDirFromEnv({ DATA_DIR: "/a folder/data" })).toBe("/a folder/data");
    expect(migrationsDirFromEnv({})).toBeUndefined();
    expect(migrationsDirFromEnv({ MIGRATIONS_DIR: "" })).toBeUndefined();
    expect(migrationsDirFromEnv({ MIGRATIONS_DIR: "   " })).toBeUndefined();
    expect(migrationsDirFromEnv({ MIGRATIONS_DIR: "/a folder/drizzle" })).toBe("/a folder/drizzle");
  });
});

describe("number settings", () => {
  it("treats only-spaces values as not set", () => {
    expect(loadConfig({ BACKUP_INTERVAL_HOURS: "   " }).backupIntervalHours).toBe(24);
    expect(loadConfig({ BACKUP_KEEP: "\t " }).backupKeep).toBe(30);
    expect(loadConfig({ PORT: "   " }).port).toBe(4820);
    expect(loadConfig({ TRUST_PROXY: "   " }).trustProxy).toBe(0);
  });
});

describe("log settings", () => {
  it("defaults to info and text, and treats blank as unset", () => {
    expect(loadConfig({})).toMatchObject({ logLevel: "info", logFormat: "text" });
    expect(loadConfig({ LOG_LEVEL: "", LOG_FORMAT: "   " })).toMatchObject({
      logLevel: "info",
      logFormat: "text",
    });
  });

  it("accepts each level and format", () => {
    for (const level of ["debug", "info", "warn", "error"] as const) {
      expect(loadConfig({ LOG_LEVEL: level }).logLevel).toBe(level);
    }
    for (const format of ["text", "json"] as const) {
      expect(loadConfig({ LOG_FORMAT: format }).logFormat).toBe(format);
    }
  });

  it("refuses other values", () => {
    expect(() => loadConfig({ LOG_LEVEL: "verbose" })).toThrow(/LOG_LEVEL/);
    expect(() => loadConfig({ LOG_FORMAT: "pretty" })).toThrow(/LOG_FORMAT/);
  });
});

describe("CORS_ORIGIN", () => {
  it("accepts one http or https origin and drops a trailing slash", () => {
    expect(loadConfig({ CORS_ORIGIN: "" }).corsOrigin).toBeUndefined();
    expect(loadConfig({}).corsOrigin).toBeUndefined();
    expect(loadConfig({ CORS_ORIGIN: "http://localhost:4830/" }).corsOrigin).toBe("http://localhost:4830");
    expect(loadConfig({ CORS_ORIGIN: "https://tasks.example.com" }).corsOrigin).toBe(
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
      expect(() => loadConfig({ CORS_ORIGIN: value })).toThrow(
        /CORS_ORIGIN.*for example http:\/\/localhost:4830/,
      );
    }
  });
});
