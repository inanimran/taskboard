import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type ServeStaticOptions, serveStatic } from "@hono/node-server/serve-static";
import { DEFAULT_APP_NAME } from "@taskboard/config";
import type { MiddlewareHandler } from "hono";

const INLINE_SCRIPT_RE = /<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi;

/**
 * Content-Security-Policy for the built web UI. Inline scripts in index.html (the theme bootstrap)
 * are allowed by hash, so a rebuild that changes them keeps working without `'unsafe-inline'` for
 * scripts. Styles allow inline values because Radix primitives position themselves via style
 * attributes; images allow https/data for markdown notes.
 */
export function webUiCsp(indexHtml: string): string {
  const scriptHashes: string[] = [];
  for (const match of indexHtml.matchAll(INLINE_SCRIPT_RE)) {
    const code = match[1] ?? "";
    if (!code.trim()) continue;
    const hash = createHash("sha256").update(code, "utf8").digest("base64");
    scriptHashes.push(`'sha256-${hash}'`);
  }
  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes].join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Fills the app name into the built index.html: the title and an inert meta tag read at startup. */
export function renderIndexHtml(template: string, appName: string): string {
  const escaped = escapeHtml(appName);
  let html = template.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escaped}</title>`);
  const meta = `<meta name="app-name" content="${escaped}" />`;
  if (/<meta\s+name=["']app-name["'][^>]*>/i.test(html)) {
    html = html.replace(/<meta\s+name=["']app-name["'][^>]*>/i, () => meta);
  } else {
    html = html.replace(/<\/head>/i, (head) => `    ${meta}\n  ${head}`);
  }
  return html;
}

function isSpaRequest(method: string, path: string): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (path === "/api" || path.startsWith("/api/")) return false;
  if (path === "/mcp" || path.startsWith("/mcp/")) return false;
  if (path === "/healthz" || path.startsWith("/healthz/")) return false;
  return true;
}

/**
 * Serves the built SPA from `webDist`: hashed assets with immutable caching, `index.html` with
 * no-cache plus security headers (including the CSP), and an `index.html` fallback for client-side
 * routes. Missing paths under `/assets/` stay 404 instead of returning HTML for a script.
 */
export function webUiMiddlewares(webDist: string, appName: string = DEFAULT_APP_NAME): MiddlewareHandler[] {
  const indexPath = join(webDist, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(`web UI directory ${webDist} has no index.html`);
  }
  const template = readFileSync(indexPath, "utf8");
  const csp = webUiCsp(template);
  const indexHtml = renderIndexHtml(template, appName);

  const addHeaders: NonNullable<ServeStaticOptions["onFound"]> = (filePath, c) => {
    if (basename(filePath) === "index.html") {
      c.header("Cache-Control", "no-cache");
      c.header("Content-Security-Policy", csp);
      c.header("Referrer-Policy", "same-origin");
      c.header("X-Frame-Options", "DENY");
    } else if (c.req.path.startsWith("/assets/")) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    }
  };

  const serveFile = serveStatic({ root: webDist, onFound: addHeaders });

  const fileHandler: MiddlewareHandler = async (c, next) => {
    if (!isSpaRequest(c.req.method, c.req.path)) {
      await next();
      return;
    }
    if (c.req.path === "/" || c.req.path === "/index.html") {
      await next();
      return;
    }
    return serveFile(c, next);
  };
  const indexHandler: MiddlewareHandler = async (c, next) => {
    if (!isSpaRequest(c.req.method, c.req.path)) {
      await next();
      return;
    }
    if (c.req.path.startsWith("/assets/")) {
      await next();
      return;
    }
    c.header("Content-Type", "text/html; charset=utf-8");
    c.header("Cache-Control", "no-cache");
    c.header("Content-Security-Policy", csp);
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Frame-Options", "DENY");
    c.status(200);
    if (c.req.method === "HEAD") return c.body(null);
    return c.body(indexHtml);
  };
  return [fileHandler, indexHandler];
}
