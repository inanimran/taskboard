import { expect, it } from "vitest";
import { meOf } from "../testing";
import { accountKeyOf } from "./accountKey";

it("names a person or a key, and nobody without either", () => {
  expect(accountKeyOf(meOf("alex"))).toBe("user:alex");
  const token = { id: "t1", name: "agent", prefix: "tb_" };
  expect(accountKeyOf({ user: null, token, workspaces: [] })).toBe("token:t1");
  expect(accountKeyOf({ user: null, token: null, workspaces: [] })).toBeNull();
  expect(accountKeyOf(null)).toBeNull();
});
