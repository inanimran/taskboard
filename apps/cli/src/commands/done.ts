import { type CompleteResult, TaskboardApiError } from "@taskboard/client";
import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { describeError, UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard done KEY-N...

Mark one or more tasks as done (completes open subtasks too).

Options:
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

type DoneResult = {
  identifier: string;
  completedIds: string[];
  spawned: CompleteResult["spawned"];
};

function stopOnError(err: unknown): boolean {
  return (
    err instanceof TaskboardApiError &&
    (err.status === 0 || err.code === "network" || err.status === 401 || err.status === 403)
  );
}

export async function run(args: string[]): Promise<number> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) {
    printHelp(help);
    return 0;
  }
  if (positionals.length === 0) throw new UsageError("done requires at least one task identifier");
  const ctx = await createContext(flags);
  const results: DoneResult[] = [];
  let failed = false;
  for (const key of positionals) {
    try {
      const result = await ctx.client.tasks.complete(key, {});
      results.push({ identifier: key, ...result });
      if (!ctx.json) {
        const next = result.spawned?.identifier ? ` (next: ${result.spawned.identifier})` : "";
        process.stdout.write(`Completed ${key}${next}\n`);
      }
    } catch (err) {
      if (stopOnError(err)) {
        if (ctx.json) writeJson(results);
        throw err;
      }
      failed = true;
      process.stderr.write(`error: ${key}: ${describeError(err).message}\n`);
    }
  }
  if (ctx.json) writeJson(results);
  return failed ? 1 : 0;
}
