// Prints the license texts of every package that ships in the image.
// Usage: pnpm -r licenses list --prod --json | node scripts/third-party-licenses.mjs [folder ...]
// The folders are packages that pnpm leaves out because they are only for one kind of machine.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const packages = Object.values(JSON.parse(await text(process.stdin)))
  .flat()
  .sort((a, b) => a.name.localeCompare(b.name));
const seen = new Set();
const licenseIn = (path) => {
  const file = readdirSync(path).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
  return file && readFileSync(join(path, file), "utf8").trim();
};
const print = (id, license, body) => console.log(`${"=".repeat(80)}\n${id} (${license})\n\n${body}\n`);
for (const { name, versions, paths, license } of packages) {
  for (const [index, path] of paths.entries()) {
    const id = `${name}@${versions[index] ?? versions[0]}`;
    if (seen.has(id)) continue;
    seen.add(id);
    print(id, license, licenseIn(path) ?? `License: ${license}`);
  }
}

// Debian's own copies of the texts, for the libraries that ask for them.
const COMMON = "/usr/share/common-licenses";
let lesser = false;
for (const path of process.argv.slice(2)) {
  const { name, version, license } = JSON.parse(readFileSync(join(path, "package.json"), "utf8"));
  if (seen.has(`${name}@${version}`)) continue;
  lesser ||= license.includes("LGPL");
  print(
    `${name}@${version}`,
    license,
    licenseIn(path) ?? readFileSync(join(path, "README.md"), "utf8").trim(),
  );
}
if (lesser) {
  for (const name of ["LGPL-3", "GPL-3"])
    print(name, "text", readFileSync(join(COMMON, name), "utf8").trim());
}
