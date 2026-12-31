import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { TaskboardApiError } from "@taskboard/client";

/** How long the connection may be silent; the server may need a while for a large file once it has it. */
const SILENCE_MS = 10 * 60_000;

/** A file is not sent somewhere else unasked, with the key along; this says where that would be. */
function redirected(status: number, from: URL, location: string): TaskboardApiError {
  const { origin, pathname } = new URL(location, from);
  const path = from.pathname.slice(from.pathname.indexOf("/api/v1/"));
  const address = pathname.endsWith(path) ? `${origin}${pathname.slice(0, -path.length)}` : origin;
  const message = `The server sends this on to ${origin}. Use that address: taskboard login --url ${address}`;
  return new TaskboardApiError(status, "redirect", message);
}

/**
 * `fetch` for files, on Node's own HTTP client. The built-in one gives up on an upload after five
 * minutes, and cannot say how large a streamed body is going to be.
 */
export const nodeFetch: typeof fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const { method = "GET", headers, signal } = init;
  const body = init.body as ReadableStream<Uint8Array> | null | undefined;
  return await new Promise<Response>((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, {
      method,
      headers: Object.fromEntries(new Headers(headers)),
      ...(signal ? { signal } : {}),
      timeout: SILENCE_MS,
    });
    req.on("timeout", () => req.destroy(new Error("the server stopped answering")));
    // Once there is an answer this changes nothing any more, such as when it came before the whole body went.
    req.on("error", reject);
    req.on("response", (res) => {
      const answer = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (value !== undefined) answer.set(name, String(value));
      }
      const status = res.statusCode ?? 502;
      if (status >= 300 && status < 400 && res.headers.location && URL.canParse(res.headers.location, url)) {
        reject(redirected(status, url, res.headers.location));
        req.destroy();
        return;
      }
      const isEmpty = [204, 205, 304].includes(status);
      if (isEmpty) res.resume();
      const stream = isEmpty ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
      resolve(new Response(stream, { status, headers: answer }));
    });
    if (!body) {
      req.end();
      return;
    }
    const source = Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]);
    source.on("error", (err) => req.destroy(err));
    req.on("close", () => source.destroy());
    source.pipe(req);
  });
};
