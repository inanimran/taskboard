import { printableText } from "./format";

/**
 * `fetch` for answers that are going to be printed. Titles, notes, comments and names are written by other
 * people, so every text in an answer is made safe for a terminal here, once, instead of at each place
 * that prints one. Nothing of it is ever sent back.
 */
export const fetchPrintable: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (!response.headers.get("content-type")?.includes("json")) return response;
  const text = await response.text();
  let body = text;
  try {
    body = JSON.stringify(
      JSON.parse(text, (_, value) => (typeof value === "string" ? printableText(value) : value)),
    );
  } catch {
    // Not what the server sends; the client says so.
  }
  const { status, headers } = response;
  return new Response(body, { status, headers });
};
