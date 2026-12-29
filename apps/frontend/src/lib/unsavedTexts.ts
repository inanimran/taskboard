import type { Workspace } from "@taskboard/client";
import { useEffect, useId } from "react";
import { currentAccount, onAccountChange, onSignOut } from "../api/client";
import { findScope, openScopes, type WorkspaceScope } from "../api/scope";
import { failedAddsOf, hasFailedAdds, scopesWithFailedAdds } from "../components/quick-add/failedAdds";
import { discardSessionsOf } from "../components/task-pane/autosave";
import {
  clearDrafts,
  draftKeyIn,
  hasUnsavedDraftText,
  scopesWithDrafts,
  type UnsentDraft,
  unsentDrafts,
  writeDraft,
} from "../components/task-pane/drafts";
import { useScope } from "./workspace";

/** Text typed in a workspace that the server does not have, for when the person can no longer save it. */
export type UnsavedText = { id: string; label: string; text: string };

const FIELDS: Record<string, string> = {
  title: "Title",
  notes: "Notes",
  comment: "Comment",
  subtask: "New subtask",
  "comment-edit": "Edited comment",
  property: "Property",
};
const TYPED = "typed";

/** Where a draft was typed, in the words of the page it was typed on. */
export function describeDraft({ name, task }: Pick<UnsentDraft, "name" | "task">): string {
  const [first = "", field = ""] = name.split(":");
  // The label may hold a name with a colon in it.
  if (first === TYPED) return name.slice(TYPED.length + 1, name.lastIndexOf(":"));
  if (first === "quick-add") return field === "dialog" ? "New task" : "Quick add";
  if (first === "new-board") return field === "key" ? "New board · Key" : "New board";
  if (first === "default-stage") return "New boards · Stage name";
  const what = FIELDS[field] ?? "Text";
  return task ? `${task} · ${what}` : what;
}

/** Fields whose text is only on screen, by the scope they are in. */
const typed = new WeakMap<WorkspaceScope, Map<string, { label: string; text: string }>>();

/** Tells about text of a field that is not stored anywhere, such as a new name. Blank while unchanged. */
export function useTypedText(label: string, text: string): void {
  const scope = useScope();
  const id = useId();
  useEffect(() => {
    if (!text.trim()) return;
    const fields = typed.get(scope) ?? new Map<string, { label: string; text: string }>();
    typed.set(scope, fields);
    fields.set(id, { label, text });
    return () => {
      fields.delete(id);
    };
  }, [scope, id, label, text]);
}

/** A name for a text without a field of its own, that no other one in the workspace has. */
export function freeTypedName(scope: string, label: string, also: readonly { name: string }[] = []): string {
  const used = new Set([...unsentDrafts(scope), ...also].map(({ name }) => name));
  let count = 1;
  while (used.has(`${TYPED}:${label}:${count}`)) count += 1;
  return `${TYPED}:${label}:${count}`;
}

/** Takes what is only on screen, each text with a name to store it under. */
export function takeTypedTexts(scope: WorkspaceScope): { name: string; text: string }[] {
  const taken: { name: string; text: string }[] = [];
  for (const { label, text } of typed.get(scope)?.values() ?? []) {
    taken.push({ name: freeTypedName(scope.key, label, taken), text });
  }
  typed.delete(scope);
  return taken;
}

/** Stores what is only on screen, so it also survives a reload. */
export function keepTypedTexts(scope: WorkspaceScope): void {
  for (const { name, text } of takeTypedTexts(scope)) writeDraft(draftKeyIn(scope, name), text);
}

const onScreen = (scope: WorkspaceScope | undefined): UnsavedText[] =>
  [...((scope && typed.get(scope)) ?? [])].map(([id, field]) => ({ id: `screen:${id}`, ...field }));

/** Whether signing out would clear text of the person, stored or in a field that is open. */
export const hasUnsavedText = (): boolean =>
  hasUnsavedDraftText() || hasFailedAdds() || openScopes().some((scope) => onScreen(scope).length > 0);

/** Every unsaved text of one person in one workspace, by the scope's key. */
export function unsavedTexts(scope: string): UnsavedText[] {
  const failed = failedAddsOf(scope)
    .all()
    .filter((add) => add.text.trim())
    .map((add) => ({ id: `failed:${add.id}`, label: "Quick add", text: add.text }));
  const drafts = unsentDrafts(scope).map((draft) => ({
    id: draft.name,
    label: describeDraft(draft),
    text: draft.value,
  }));
  return [...drafts, ...failed, ...onScreen(findScope(scope))];
}

/** Drops everything typed in a workspace, once its owner has seen it or said so. */
export function forgetTexts(scope: string): void {
  // The fields first: one that is still open would store its text again as it closes.
  discardSessionsOf(scope);
  failedAddsOf(scope).clear();
  clearDrafts(scope);
  offerLater(scope, []);
}

const OFFERS = "taskboard-left-behind:";

function offered(scope: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(`${OFFERS}${scope}`) ?? "[]");
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

function offerLater(scope: string, ids: readonly string[]): void {
  try {
    if (ids.length) localStorage.setItem(`${OFFERS}${scope}`, JSON.stringify(ids));
    else localStorage.removeItem(`${OFFERS}${scope}`);
  } catch {
    // Without storage the texts are gone after a reload as well.
  }
}

/** Notes which texts somebody could not save when they lost a workspace, for when they get back in. */
export function rememberLeftBehind(scope: string, texts: readonly Pick<UnsavedText, "id">[]): void {
  offerLater(scope, [...new Set([...offered(scope), ...texts.map(({ id }) => id)])]);
}

/** Whether the field a text was typed in shows it again; what was only on screen has none that would. */
export const hasOwnPlace = (id: string): boolean => !id.startsWith(`${TYPED}:`);

/** What was left behind in a workspace the person is in again, and has neither copied nor dismissed. */
export function textsToOffer(scope: string): UnsavedText[] {
  const ids = new Set(offered(scope));
  if (ids.size === 0) return [];
  const texts = unsavedTexts(scope).filter(({ id }) => ids.has(id));
  if (texts.length === 0) offerLater(scope, []);
  return texts;
}

/**
 * The person has copied or dismissed these. Text of a field that has it stored stays there, to go on with;
 * the rest has no other place, so it goes.
 */
export function settleOffered(scope: string, ids: readonly string[]): void {
  offerLater(
    scope,
    offered(scope).filter((id) => !ids.includes(id)),
  );
  for (const id of ids) if (!hasOwnPlace(id)) writeDraft(draftKeyIn({ key: scope }, id), null);
}

const NAMES = "taskboard-workspace-names:";

function readNames(account: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(`${NAMES}${account}`) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Names of workspaces say who somebody works with, so they do not stay for the next person here. */
function clearRemembered(isGone: (account: string) => boolean): void {
  try {
    for (const key of Object.keys(localStorage)) {
      const start = [NAMES, OFFERS].find((prefix) => key.startsWith(prefix));
      if (start && isGone(key.slice(start.length))) localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors.
  }
}

onSignOut((deliberate) => {
  if (deliberate) clearRemembered(() => true);
});
onAccountChange(() => {
  const mine = currentAccount();
  clearRemembered((owner) => owner !== mine && !owner.startsWith(`${mine}:`));
});

const scopesWithTexts = (account: string) => [
  ...new Set([...scopesWithDrafts(account), ...scopesWithFailedAdds(account)]),
];

/**
 * Remembers what the person's workspaces are called, to name one they lost since. Names nobody needs any
 * more go away.
 */
export function rememberNames(account: string, workspaces: readonly Workspace[]): void {
  const known = readNames(account);
  const withTexts = scopesWithTexts(account).map((scope) => scope.slice(account.length + 1));
  const kept = withTexts.flatMap((id) => (known[id] ? [[id, known[id]] as const] : []));
  const names = { ...Object.fromEntries(kept), ...Object.fromEntries(workspaces.map((w) => [w.id, w.name])) };
  try {
    localStorage.setItem(`${NAMES}${account}`, JSON.stringify(names));
  } catch {
    // Without storage there are no drafts to name either.
  }
}

export type LeftBehind = {
  scope: string;
  name: string;
  reason: "removed" | "archived";
  texts: UnsavedText[];
};

/** Texts of workspaces the person can no longer use, for example after a reload in the middle of that. */
export function leftBehindTexts(account: string, workspaces: readonly Workspace[]): LeftBehind[] {
  const names = readNames(account);
  return scopesWithTexts(account).flatMap((scope) => {
    const id = scope.slice(account.length + 1);
    const workspace = workspaces.find((item) => item.id === id);
    if (workspace && workspace.archivedAt === null) return [];
    const texts = unsavedTexts(scope);
    if (texts.length === 0) return [];
    const reason = workspace ? ("archived" as const) : ("removed" as const);
    return [{ scope, name: workspace?.name ?? names[id] ?? "a workspace", reason, texts }];
  });
}
