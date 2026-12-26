import { chmodSync, closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { dataDirFromEnv } from "@taskboard/config";
import { backupDb } from "@taskboard/core";

const USAGE = "Usage: node backup.mjs <destination.db>  (backs up $DATA_DIR/taskboard.db)";

async function main(): Promise<void> {
  const destArg = process.argv[2];
  if (destArg === "--help" || destArg === "-h") {
    console.log(USAGE);
    return;
  }
  if (!destArg) throw new Error(USAGE);

  const dataDir = dataDirFromEnv();
  const source = resolve(dataDir, "taskboard.db");
  if (!existsSync(source)) throw new Error(`database not found at ${source}`);

  const dest = resolve(destArg);
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  try {
    // Create 0600 before SQLite writes to it so the raw copy is never world-readable.
    const fd = openSync(tmp, "wx", 0o600);
    closeSync(fd);
    chmodSync(tmp, 0o600);
    await backupDb(source, tmp);
    renameSync(tmp, dest);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
  console.log(`Backed up ${source} to ${dest}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
