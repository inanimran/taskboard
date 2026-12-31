import type { OwnSettings, TaskboardClient, WorkspaceClient } from "@taskboard/client";
import { type ConnectionFlags, createClientFor } from "./config";
import { fetchPrintable } from "./fetchPrintable";
import { type Colors, createColors } from "./format";

export type CommandContext = {
  /** The workspace this command is about. */
  client: WorkspaceClient;
  /** What belongs to no workspace, such as the person's own time zone. */
  server: TaskboardClient;
  url: string;
  json: boolean;
  color: boolean;
  width: number;
  now: Date;
  colors: Colors;
};

export async function createContext(flags: ConnectionFlags & { json?: boolean }): Promise<CommandContext> {
  const json = Boolean(flags.json);
  const { client, server, url } = createClientFor(flags, json ? undefined : fetchPrintable);
  const noColor = process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "";
  const color = !json && Boolean(process.stdout.isTTY) && !noColor;
  return {
    client,
    server,
    url,
    json,
    color,
    width: process.stdout.columns ?? 100,
    now: new Date(),
    colors: createColors(color),
  };
}

export async function loadDisplay(server: TaskboardClient): Promise<OwnSettings> {
  return await server.settings.get();
}

export async function getTimezone(server: TaskboardClient): Promise<string> {
  return (await loadDisplay(server)).timezone;
}
