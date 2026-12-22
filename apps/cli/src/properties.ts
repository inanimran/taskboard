import type { BoardProperty } from "@taskboard/client";
import type { PropFlag } from "./args";
import { CliError, UsageError } from "./errors";

const propertyList = (defs: BoardProperty[]) =>
  defs.length ? defs.map((def) => def.name).join(", ") : "(none)";

/** Converts `--prop Name=value` flags into an API property map using the board's definitions. */
function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

export function buildPropertyMap(flags: PropFlag[], defs: BoardProperty[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const flag of flags) {
    const needle = flag.name.trim();
    const def =
      defs.find((item) => item.id === needle) ??
      defs.find((item) => item.name === needle) ??
      defs.find((item) => item.name.toLowerCase() === needle.toLowerCase());
    if (!def) {
      throw new CliError(
        `Unknown property "${flag.name}" on this board. Valid properties: ${propertyList(defs)}`,
      );
    }
    const value = flag.value;
    if (value === "") {
      setOwn(out, def.name, null);
      continue;
    }
    switch (def.type) {
      case "number": {
        const number = Number(value);
        if (!Number.isFinite(number)) {
          throw new UsageError(`Invalid --prop "${flag.name}=${value}": expected a number`);
        }
        setOwn(out, def.name, number);
        break;
      }
      case "checkbox": {
        const lower = value.trim().toLowerCase();
        if (["true", "1", "yes", "on"].includes(lower)) setOwn(out, def.name, true);
        else if (["false", "0", "no", "off"].includes(lower)) setOwn(out, def.name, false);
        else throw new UsageError(`Invalid --prop "${flag.name}=${value}": expected true or false`);
        break;
      }
      case "multi_select": {
        const items = value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        setOwn(out, def.name, items.length ? items : null);
        break;
      }
      default:
        setOwn(out, def.name, value);
    }
  }
  return out;
}

export function displayPropertyValue(def: BoardProperty, raw: unknown): string {
  if (raw === undefined || raw === null) return "-";
  if (def.type === "checkbox") return raw ? "true" : "false";
  if (def.type === "select" && typeof raw === "string") {
    return def.options.find((option) => option.id === raw)?.name ?? raw;
  }
  if (def.type === "multi_select" && Array.isArray(raw)) {
    return raw
      .map((id) =>
        typeof id === "string" ? (def.options.find((option) => option.id === id)?.name ?? id) : String(id),
      )
      .join(", ");
  }
  return String(raw);
}
