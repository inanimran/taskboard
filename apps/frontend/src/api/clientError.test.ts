import { TaskboardApiError } from "@taskboard/client";
import { expect, it } from "vitest";
import { errorMessage } from "./client";

it("turns an assignment refusal into a plain sentence", () => {
  expect(errorMessage(new TaskboardApiError(400, "invalid", 'assigneeId: "carol" is disabled'))).toBe(
    "carol is turned off",
  );
  expect(errorMessage(new TaskboardApiError(400, "invalid", "assigneeId: user not found"))).toBe(
    "That person no longer exists",
  );
});
