import { expect, it } from "vitest";
import { idColumnWidth } from "./idColumn";

it("keeps 64px as the minimum for short ids", () => {
  expect(idColumnWidth(["HOME-1", "WEB-12"])).toBe("max(64px, 7ch)");
});

it("lets the longest id decide the width", () => {
  expect(idColumnWidth(["HOME-1", "PHONE-123456", "WEB-2"])).toBe("max(64px, 12.75ch)");
  expect(idColumnWidth(["WWW-123456"])).toBe("max(64px, 11.88ch)");
  expect(idColumnWidth(["MOMWW-123456"])).toBe("max(64px, 14.5ch)");
});

it("uses plain 64px when there are no ids", () => {
  expect(idColumnWidth([])).toBe("64px");
});
