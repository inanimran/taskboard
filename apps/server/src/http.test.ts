import { describe, expect, it } from "vitest";
import { mapError } from "./http";

function withCode(code: string, message = "database error"): Error {
  return Object.assign(new Error(message), { code });
}

describe("mapError database errors", () => {
  it("turns NUL text and out-of-range numbers into validation errors", () => {
    for (const code of ["22021", "22P05"]) {
      expect(mapError(withCode(code))).toMatchObject({
        status: 400,
        code: "invalid",
        message: "Text must not contain NUL characters",
      });
    }
    expect(mapError(withCode("22003"))).toMatchObject({
      status: 400,
      code: "invalid",
      message: "Number is out of range",
    });
    for (const code of ["22007", "22008"]) {
      expect(mapError(withCode(code))).toMatchObject({
        status: 400,
        code: "invalid",
        message: "Invalid date or time",
      });
      expect(mapError(new Error("outer", { cause: withCode(code) }))).toMatchObject({
        status: 400,
        code: "invalid",
      });
    }
    expect(mapError(new Error("outer", { cause: withCode("22021") }))).toMatchObject({
      status: 400,
      code: "invalid",
    });
  });

  it("turns passing database failures into 503 with a plain message", () => {
    for (const code of ["08006", "25P03", "57P03", "ECONNREFUSED", "40P01", "40001", "55P03"]) {
      expect(mapError(withCode(code))).toMatchObject({
        status: 503,
        code: "unavailable",
        message: "Database is not available right now",
      });
      expect(mapError(new Error("outer", { cause: withCode(code) }))).toMatchObject({
        status: 503,
        code: "unavailable",
      });
    }
    for (const message of ["Connection terminated unexpectedly", "timeout exceeded when trying to connect"]) {
      expect(mapError(new Error(message))).toMatchObject({ status: 503, code: "unavailable" });
      expect(mapError(new Error("outer", { cause: new Error(message) }))).toMatchObject({
        status: 503,
        code: "unavailable",
      });
    }
  });

  it("keeps other failures as internal errors", () => {
    expect(mapError(new Error("unexpected"))).toMatchObject({
      status: 500,
      code: "internal_error",
      message: "Internal server error",
    });
  });
});
