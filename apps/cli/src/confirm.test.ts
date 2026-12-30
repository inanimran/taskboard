import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { confirm } from "./confirm";

async function ask(typed: string): Promise<[boolean, string]> {
  const input = new PassThrough();
  const output = new PassThrough();
  const answer = confirm("Replace it?", { input, output });
  input.end(typed);
  return [await answer, String(output.read())];
}

it("takes only yes for yes", async () => {
  for (const yes of ["y\n", " YES \n"]) expect(await ask(yes)).toEqual([true, "Replace it? [y/N] "]);
  for (const no of ["\n", "n\n", "yep\n"]) expect((await ask(no))[0]).toBe(false);
});

it("takes the end of the input for no", async () => {
  expect(await ask("")).toEqual([false, "Replace it? [y/N] \n"]);
});
