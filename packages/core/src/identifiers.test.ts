import { describe, expect, it } from "vitest";
import { normalizeBoardKey, parseTaskIdentifier, suggestBoardKey, taskIdentifierOf } from "./identifiers";

describe("suggestBoardKey", () => {
  it("takes the initials of a multi-word name", () => {
    expect(suggestBoardKey("Client Onboarding")).toBe("CO");
    expect(suggestBoardKey("Personal CRM")).toBe("PC");
    expect(suggestBoardKey("Q4 Sales Pipeline Follow Up Tasks")).toBe("QSPFU");
  });

  it("takes the first three letters of a single word", () => {
    expect(suggestBoardKey("Website")).toBe("WEB");
    expect(suggestBoardKey("Ops")).toBe("OPS");
    expect(suggestBoardKey("Go")).toBe("GO");
  });

  it("pads a one-letter word and falls back when no letters remain", () => {
    expect(suggestBoardKey("X")).toBe("XX");
    expect(suggestBoardKey("2026 Website")).toBe("WEB");
    expect(suggestBoardKey("A & B")).toBe("AB");
    expect(suggestBoardKey("   ")).toBe("TSK");
    expect(suggestBoardKey("12345")).toBe("TSK");
  });
});

describe("normalizeBoardKey", () => {
  it("trims and uppercases a valid key", () => {
    expect(normalizeBoardKey(" web ")).toBe("WEB");
    expect(normalizeBoardKey("A1")).toBe("A1");
    expect(normalizeBoardKey("ABCDE")).toBe("ABCDE");
  });

  it("rejects keys outside the 2-5 character shape", () => {
    for (const raw of ["A", "1AB", "ABCDEF", "WE B", "W-B", ""]) {
      expect(() => normalizeBoardKey(raw)).toThrow(/key/i);
    }
  });
});

describe("parseTaskIdentifier", () => {
  it("accepts the four spellings and leading zeros", () => {
    expect(parseTaskIdentifier("WEB-12")).toEqual({ key: "WEB", number: 12 });
    expect(parseTaskIdentifier("web-12")).toEqual({ key: "WEB", number: 12 });
    expect(parseTaskIdentifier("web12")).toEqual({ key: "WEB", number: 12 });
    expect(parseTaskIdentifier("web 12")).toEqual({ key: "WEB", number: 12 });
    expect(parseTaskIdentifier("WEB-012")).toEqual({ key: "WEB", number: 12 });
    expect(parseTaskIdentifier("  web-12  ")).toEqual({ key: "WEB", number: 12 });
  });

  it("rejects anything that is not identifier-shaped", () => {
    expect(parseTaskIdentifier("WEB-0")).toBeNull();
    expect(parseTaskIdentifier("12")).toBeNull();
    expect(parseTaskIdentifier("WEB-")).toBeNull();
    expect(parseTaskIdentifier("TOOLONG-1")).toBeNull();
    expect(parseTaskIdentifier("")).toBeNull();
  });

  it("formats and parses back to the same identifier", () => {
    expect(taskIdentifierOf("WEB", 12)).toBe("WEB-12");
    expect(parseTaskIdentifier(taskIdentifierOf("OPS", 7))).toEqual({ key: "OPS", number: 7 });
  });
});
