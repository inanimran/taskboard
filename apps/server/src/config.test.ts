import { describe, expect, it } from "vitest";
import { DEFAULT_APP_NAME, loadConfig } from "./config";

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
