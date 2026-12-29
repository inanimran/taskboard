import { useState } from "react";
import type { Me } from "../api/me";
import {
  forgetTexts,
  hasOwnPlace,
  type LeftBehind,
  leftBehindTexts,
  rememberLeftBehind,
  rememberNames,
  settleOffered,
  textsToOffer,
} from "../lib/unsavedTexts";
import { AccessLostDialog, UnsavedTextsDialog } from "./AccessLostDialog";

/** The accounts this page load has looked through. Losing a workspace later is noticed as it happens. */
const checked = new Set<string>();

/**
 * Once per page load: texts typed in workspaces the person lost while they were away, or before they
 * reloaded in the middle of it. Each is shown before it is cleared.
 */
export function LeftBehindTexts({ account, me }: { account: string; me: Me }) {
  const [found, setFound] = useState<LeftBehind[]>(() => {
    if (checked.has(account)) return [];
    checked.add(account);
    const left = leftBehindTexts(account, me.workspaces);
    rememberNames(account, me.workspaces);
    for (const { scope, texts } of left) rememberLeftBehind(scope, texts);
    return left;
  });
  const [first, ...rest] = found;
  if (!first) return null;
  return (
    <AccessLostDialog
      key={first.scope}
      name={first.name}
      reason={first.reason}
      texts={first.texts}
      leaveLabel="Continue"
      onLeave={() => {
        forgetTexts(first.scope);
        setFound(rest);
      }}
    />
  );
}

/**
 * In a workspace somebody is in again: what they had not saved when they lost it. Each text is offered
 * until it was copied or this was closed.
 */
export function ReturnedTexts({ scope, name }: { scope: string; name: string }) {
  const [texts, setTexts] = useState(() => textsToOffer(scope));
  if (texts.length === 0) return null;
  const inPlace = texts.filter(({ id }) => hasOwnPlace(id)).length;
  const note =
    inPlace === texts.length
      ? "It is also still where you typed it."
      : inPlace === 0
        ? "Closing this clears it from this browser."
        : "Text on tasks and in quick adds is also still where you typed it. Closing this clears the rest.";
  return (
    <UnsavedTextsDialog
      title={`Your unsaved text in ${name}`}
      description="You typed this earlier and it was never saved. Copy anything you want to keep."
      texts={texts}
      note={note}
      closeLabel="Done"
      onCopied={(ids) => settleOffered(scope, ids)}
      onClose={() => {
        settleOffered(
          scope,
          texts.map(({ id }) => id),
        );
        setTexts([]);
      }}
    />
  );
}
