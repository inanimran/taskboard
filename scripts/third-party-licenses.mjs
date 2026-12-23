// Prints the license texts of every package that ships in the image.
// Usage: pnpm -r licenses list --prod --json | node scripts/third-party-licenses.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const packages = Object.values(JSON.parse(await text(process.stdin)))
  .flat()
  .sort((a, b) => a.name.localeCompare(b.name));
const seen = new Set();
for (const { name, versions, paths, license } of packages) {
  for (const [index, path] of paths.entries()) {
    const id = `${name}@${versions[index] ?? versions[0]}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const file = readdirSync(path).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
    console.log(`${"=".repeat(80)}\n${id} (${license})\n`);
    console.log(file ? readFileSync(join(path, file), "utf8").trim() : `License: ${license}`);
    console.log();
  }
}
