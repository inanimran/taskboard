import type { TaskboardClient } from "@taskboard/client";
import type { TimeFormat } from "@taskboard/core/browser";
import { type ConnectionFlags, createClientFor } from "./config";
import { type Colors, createColors } from "./format";

export type CommandContext = {
  client: TaskboardClient;
  url: string;
  json: boolean;
  color: boolean;
  width: number;
  now: Date;
  colors: Colors;
};

export async function createContext(flags: ConnectionFlags & { json?: boolean }): Promise<CommandContext> {
  const { client, url } = createClientFor(flags);
  const json = Boolean(flags.json);
  const noColor = process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "";
  const color = !json && Boolean(process.stdout.isTTY) && !noColor;
  return {
    client,
    url,
    json,
    color,
    width: process.stdout.columns ?? 100,
    now: new Date(),
    colors: createColors(color),
  };
}

export type WorkspaceDisplay = { timezone: string; timeFormat: TimeFormat };

export async function getWorkspaceDisplay(client: TaskboardClient): Promise<WorkspaceDisplay> {
  const settings = await client.settings.get();
  const format = settings.personal.timeFormat;
  return {
    timezone: settings.personal.timezone,
    timeFormat: format === "12h" || format === "24h" ? format : "auto",
  };
}

export async function getTimezone(client: TaskboardClient): Promise<string> {
  return (await getWorkspaceDisplay(client)).timezone;
}
