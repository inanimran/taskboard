import { canManageAccount } from "@taskboard/core/browser";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { useRenameWorkspace, useServerRole } from "../../../api/hooks";
import { focusField } from "../../../lib/focusField";
import { useTypedText } from "../../../lib/unsavedTexts";
import { useWorkspace } from "../../../lib/workspace";
import { Button, Input, useToast } from "../../../ui";
import { CARD_CLASS, CARD_TITLE_CLASS, FIELD_ERROR, FIELD_HINT } from "../formStyles";
import { ChangeWorkspaceAddressDialog } from "./ChangeWorkspaceAddressDialog";

const LABEL = "text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]";

/** The workspace's name, and its address, which only the server's owner and admins change. */
export function WorkspaceSection() {
  const workspace = useWorkspace();
  const canMove = canManageAccount(useServerRole(), "member");
  const rename = useRenameWorkspace();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  /** Null while the field shows the name as it is, so a change by somebody else arrives in it. */
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const name = typed ?? workspace.name;
  const isChanged = name.trim() !== workspace.name;
  useTypedText("Workspace name", isChanged ? name : "");
  const host = typeof window === "undefined" ? "" : window.location.host;

  useEffect(() => {
    if (typed !== null && typed === workspace.name) setTyped(null);
  }, [typed, workspace.name]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (rename.isPending) return;
    if (!name.trim()) {
      setError("Enter a workspace name.");
      return focusField(inputRef.current);
    }
    if (!isChanged) return;
    setError(null);
    try {
      const updated = await rename.mutateAsync({ id: workspace.id, name: name.trim() });
      setTyped(null);
      toast({ title: `Renamed workspace to “${updated.name}”` });
    } catch (err) {
      setError(errorMessage(err, "Could not rename the workspace. Try again."));
    }
  };

  return (
    <section className={CARD_CLASS}>
      <h2 className={CARD_TITLE_CLASS}>Workspace</h2>
      <form onSubmit={save} noValidate className="mt-3 border-t border-border py-3">
        <label htmlFor="workspace-name" className={LABEL}>
          Name
        </label>
        <div className="mt-1 flex items-center gap-2">
          <Input
            ref={inputRef}
            id="workspace-name"
            name="workspace-name"
            autoComplete="off"
            maxLength={100}
            value={name}
            onChange={(event) => {
              setTyped(event.target.value);
              setError(null);
            }}
            invalid={Boolean(error)}
            disabled={rename.isPending}
            className="sm:max-w-70"
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={rename.isPending}
            disabled={!isChanged || !name.trim()}
          >
            Save
          </Button>
        </div>
        {error && (
          <p role="alert" className={FIELD_ERROR}>
            {error}
          </p>
        )}
        {!error && typed !== null && !name.trim() && (
          <p className={FIELD_ERROR} role="alert">
            Enter a workspace name.
          </p>
        )}
      </form>
      <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <div className="min-w-0">
          <div className={LABEL}>Address</div>
          <div
            className="truncate font-mono text-sm text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
            title={`${host}/${workspace.slug}`}
          >
            {host}/{workspace.slug}
          </div>
          {!canMove && <p className={FIELD_HINT}>Only a server owner or admin can change the address.</p>}
        </div>
        {canMove && (
          <Button
            ref={buttonRef}
            size="sm"
            variant="secondary"
            aria-label="Change address"
            onClick={() => setChanging(true)}
          >
            Change
          </Button>
        )}
      </div>
      <ChangeWorkspaceAddressDialog
        workspace={changing ? workspace : null}
        onClose={() => {
          setChanging(false);
          requestAnimationFrame(() => buttonRef.current?.focus());
        }}
      />
    </section>
  );
}
