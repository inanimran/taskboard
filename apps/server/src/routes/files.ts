import {
  attachFile,
  type FileStore,
  fileAttachSchema,
  isSafeImage,
  removeAttachment,
  restoreAttachment,
  ServiceError,
  toTaskFile,
} from "@taskboard/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { incomplete, streamBody } from "../body";
import { ApiError, type AppEnv, parseBody, parseIdempotencyKey, parseQuery } from "../http";

export type FileRouteDeps = {
  files: FileStore;
  /** Set when the web app is on another origin, which then may show pictures from here. */
  corsOrigin?: string | undefined;
};

const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const uploadQuery = z.object({ attach: flag.default(true) }).strict();
const downloadQuery = z
  .object({ preview: flag.default(false), download: flag.default(false), info: flag.default(false) })
  .strict();

/** The name from `X-Filename`, percent-encoded because a header cannot hold every character. */
function fileNameOf(c: Context<AppEnv>): string {
  const raw = c.req.header("x-filename");
  if (raw === undefined) throw new ApiError(400, "invalid", "X-Filename: say what the file is called");
  if (raw.length > 4000) throw new ApiError(400, "invalid", "X-Filename: this name is too long");
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ApiError(400, "invalid", "X-Filename: percent-encode the name of the file");
  }
}

/** Uploads and attachments, inside a workspace. */
export function attachmentRoutes({ files }: FileRouteDeps) {
  const routes = new Hono<AppEnv>();

  routes.post("/tasks/:idOrKey/files", async (c) => {
    const { attach } = parseQuery(c, uploadQuery);
    const type = c.req.header("content-type")?.toLowerCase() ?? "";
    if (type.startsWith("multipart/")) {
      throw new ApiError(415, "unsupported_media_type", "Send the file itself as the body, not a form");
    }
    const announced = c.req.header("content-length");
    const { signal } = c.req.raw;
    const body = streamBody(c.req.raw);
    const answer = await files
      .upload(c.get("ctx"), {
        taskId: c.req.param("idOrKey"),
        name: fileNameOf(c),
        size: announced === undefined ? null : Number(announced),
        body,
        attach,
        key: parseIdempotencyKey(c),
        signal,
        mayFinish: c.get("signInAgain"),
      })
      .catch((err: unknown) => {
        // Cancelled by whoever sent it, which is no failure of the server.
        throw signal.aborted && err === signal.reason ? incomplete() : err;
      });
    // A file that is here from a first try is not read again, but some clients only listen once they
    // have sent everything.
    for await (const _ of body);
    return c.json(answer, 201);
  });

  routes.post("/tasks/:idOrKey/attachments", async (c) => {
    const { fileId } = await parseBody(c, fileAttachSchema);
    return c.json(await attachFile(c.get("ctx"), c.req.param("idOrKey"), fileId), 201);
  });

  routes.delete("/attachments/:id", async (c) => {
    await removeAttachment(c.get("ctx"), c.req.param("id"));
    return c.body(null, 204);
  });

  routes.post("/attachments/:id/restore", async (c) => {
    return c.json(await restoreAttachment(c.get("ctx"), c.req.param("id")));
  });

  return routes;
}

/**
 * What a file may do when a browser opens it as a page of its own: nothing. Whoever uploaded it could
 * have written anything into it, and it comes from the address of the web app.
 */
const CONTENT_POLICY =
  "default-src 'none'; sandbox; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'";

function dispositionOf(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** The contents of files, outside of any workspace: the sign-in check has found out which one it is. */
export function fileRoutes({ files, corsOrigin }: FileRouteDeps) {
  const routes = new Hono<AppEnv>();

  routes.get("/files/:id", async (c) => {
    const { preview, download, info } = parseQuery(c, downloadQuery);
    const row = await files.find(c.get("ctx"), c.req.param("id").toLowerCase());
    if (!row || (preview && row.previewSize === null)) {
      throw new ServiceError("not_found", "File not found");
    }
    if (info)
      return c.json({ ...toTaskFile(row), workspaceId: row.workspaceId }, 200, {
        "Cache-Control": "no-store",
      });
    const type = preview ? "image/webp" : row.contentType;
    const inline = !download && isSafeImage(type);
    const etag = `"${row.sha256}${preview ? "-preview" : ""}"`;
    const headers: Record<string, string> = {
      // Asked for again each time, because somebody may have lost access since.
      "Cache-Control": "private, no-cache",
      ETag: etag,
      "Content-Security-Policy": CONTENT_POLICY,
      "Cross-Origin-Resource-Policy": corsOrigin ? "same-site" : "same-origin",
      "Referrer-Policy": "no-referrer",
      "Content-Type": type.startsWith("text/") ? `${type}; charset=utf-8` : type,
      "Content-Disposition": dispositionOf(inline ? "inline" : "attachment", row.name),
      "Accept-Ranges": "none",
    };
    const known = c.req.header("if-none-match")?.split(",") ?? [];
    if (known.some((tag) => tag.trim().replace(/^W\//, "") === etag)) return c.body(null, 304, headers);
    headers["Content-Length"] = String(preview ? row.previewSize : row.size);
    if (c.req.raw.method === "HEAD") return c.body(null, 200, headers);
    const { stream } = await files.open(row, { preview });
    return c.body(stream, 200, headers);
  });

  return routes;
}
