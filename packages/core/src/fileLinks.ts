/**
 * Links to uploaded files in notes and comments. They look the same in every workspace, and only
 * somebody who may see the file gets it from there.
 */
export const FILE_PATH = "/api/v1/files/";

export const fileLinkOf = (id: string): string => `${FILE_PATH}${id}`;

/** The link to write into a text; one to a picture shows it there. */
export function markdownLinkOf({ id, name, hasPreview }: { id: string; name: string; hasPreview: boolean }) {
  return `${hasPreview ? "!" : ""}[${name.replace(/[\\[\]`*_<>~&]/g, "\\$&")}](${fileLinkOf(id)})`;
}

const LINK = /\/api\/v1\/files\/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})(?![0-9a-zA-Z-])/g;

/**
 * The ids of all files a text links to, each once. Also those in code: a file that is kept although
 * nobody sees it does less harm than one that is gone although somebody does.
 */
export function findFileLinks(text: string): string[] {
  return [...new Set(Array.from(text.matchAll(LINK), (match) => (match[1] ?? "").toLowerCase()))];
}
