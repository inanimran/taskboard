import { createInterface } from "node:readline";

/** Asks a question on the terminal. Anything but yes means no, and so does the end of the input. */
export function confirm(
  question: string,
  { input, output }: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream } = {
    input: process.stdin,
    // Not standard output, which may be read by a program.
    output: process.stderr,
  },
): Promise<boolean> {
  return new Promise((resolve) => {
    const lines = createInterface({ input, output });
    let answer: string | null = null;
    lines.question(`${question} [y/N] `, (typed) => {
      answer = typed;
      lines.close();
    });
    // Also after Ctrl+D or Ctrl+C, which leave the cursor behind the question.
    lines.on("close", () => {
      if (answer === null) output.write("\n");
      resolve(answer !== null && /^y(es)?$/i.test(answer.trim()));
    });
  });
}
