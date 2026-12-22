import { describe, expect, it } from "vitest";
import { stageFraction } from "./stageFraction";

describe("stageFraction", () => {
  it("maps a stage position to progress from first to last", () => {
    expect([0].map((i) => stageFraction(i, 1))).toEqual([0]);
    expect([0, 1].map((i) => stageFraction(i, 2))).toEqual([0, 1]);
    expect([0, 1, 2].map((i) => stageFraction(i, 3))).toEqual([0, 0.5, 1]);
    expect([0, 1, 2, 3, 4].map((i) => stageFraction(i, 5))).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });
});
