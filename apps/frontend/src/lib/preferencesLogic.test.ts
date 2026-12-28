import { describe, expect, it } from "vitest";
import { activeDefaultBoard, boardOptionsForDefault, browserTimezoneOffer } from "./preferencesLogic";

describe("preferences helpers", () => {
  it("offers the browser zone only when it is valid and differs from the saved one", () => {
    expect(browserTimezoneOffer("UTC", "Europe/Berlin")).toBe("Europe/Berlin");
    expect(browserTimezoneOffer("Europe/Berlin", "Europe/Berlin")).toBeNull();
    expect(browserTimezoneOffer("UTC", undefined)).toBeNull();
    expect(browserTimezoneOffer("UTC", "Not/AZone")).toBeNull();
  });

  it("lists active boards and picks the saved or first active default", () => {
    const boards = [
      { id: "b1", name: "Product", key: "PRD" },
      { id: "b2", name: "Platform", key: "PLT" },
    ];
    expect(boardOptionsForDefault(boards)).toEqual([
      { value: "b1", label: "Product (PRD)" },
      { value: "b2", label: "Platform (PLT)" },
    ]);
    expect(activeDefaultBoard("b2", boards)).toBe("b2");
    expect(activeDefaultBoard("missing", boards)).toBe("b1");
    expect(activeDefaultBoard(null, [])).toBe("");
  });
});
