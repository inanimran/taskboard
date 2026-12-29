import type { ApiTokenRecord } from "@taskboard/client";
import { Check, Copy, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useCreateToken, useRevokeToken, useTokens } from "../../api/hooks";
import { copyText } from "../../lib/clipboard";
import { formatRelativeTime } from "../../lib/date";
import { useRequestGuard } from "../../lib/requestGuard";
import { useTypedText } from "../../lib/unsavedTexts";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Spinner,
  useToast,
} from "../../ui";

export type CreatedToken = { id: string; token: string };

export function TokensSection({
  createdToken,
  onCreated,
  onDismiss,
}: {
  createdToken: CreatedToken | null;
  onCreated: (created: CreatedToken) => void;
  onDismiss: () => void;
}) {
  const { data: tokens = [], isLoading: tokensLoading } = useTokens();
  const createToken = useCreateToken();
  const revokeToken = useRevokeToken();
  const guard = useRequestGuard();
  const { toast } = useToast();

  const [tokenName, setTokenName] = useState("");
  useTypedText("New agent key", tokenName);
  const [copiedToken, setCopiedToken] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<ApiTokenRecord | null>(null);
  const seenCreatedIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!copiedToken) return;
    const id = window.setTimeout(() => setCopiedToken(false), 1600);
    return () => window.clearTimeout(id);
  }, [copiedToken]);

  const activeTokens = useMemo(() => tokens.filter((t) => t.revokedAt === null), [tokens]);

  useEffect(() => {
    if (!createdToken) {
      seenCreatedIdRef.current = null;
      return;
    }
    if (activeTokens.some((t) => t.id === createdToken.id)) {
      seenCreatedIdRef.current = createdToken.id;
    } else if (seenCreatedIdRef.current === createdToken.id) {
      onDismiss();
    }
  }, [createdToken, activeTokens, onDismiss]);

  const handleCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    const name = tokenName.trim();
    if (!name) return;
    const claim = guard.begin();
    if (!claim) return;
    try {
      const res = await createToken.mutateAsync({ name });
      if (!claim.current()) return;
      onCreated({ id: res.record.id, token: res.token });
      setTokenName("");
      toast({ title: `Created key "${res.record.name}"`, variant: "success" });
    } catch (err) {
      if (!claim.current()) return;
      toast({
        title: "Could not create key",
        description: errorMessage(err, "Failed to create agent key."),
        variant: "danger",
        group: {
          key: "failed:token",
          title: (count) => `Could not update ${count} tokens`,
        },
      });
    } finally {
      if (claim.current()) createToken.reset();
      claim.end();
    }
  };

  const handleCopyToken = async (token: string) => {
    try {
      await copyText(token);
      setCopiedToken(true);
    } catch (err) {
      toast({
        title: "Copy failed",
        description: errorMessage(
          err,
          err instanceof Error ? err.message : "Could not copy token to clipboard.",
        ),
        variant: "danger",
      });
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    const revokedId = revokeTarget.id;
    try {
      await revokeToken.mutateAsync(revokedId);
      if (createdToken?.id === revokedId) onDismiss();
      toast({ title: `Revoked key "${revokeTarget.name}"` });
      setRevokeTarget(null);
    } catch (err) {
      toast({
        title: "Could not revoke key",
        description: errorMessage(err, "Failed to revoke agent key."),
        variant: "danger",
        group: {
          key: "failed:token",
          title: (count) => `Could not update ${count} tokens`,
        },
      });
    }
  };

  return (
    <>
      <section className="space-y-4 rounded-[var(--radius-lg)] border border-border bg-surface p-4">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)] pointer-coarse:leading-6">
            Your agent keys
          </h2>
        </div>

        <form
          onSubmit={handleCreateToken}
          className="flex items-center gap-2 pointer-coarse:flex-wrap max-sm:flex-col max-sm:items-stretch"
        >
          <Input
            aria-label="New agent key name"
            placeholder="Key name (e.g. Claude MCP, CLI)"
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
            maxLength={100}
            className="flex-1 max-sm:flex-none"
          />
          <Button
            type="submit"
            variant="secondary"
            disabled={!tokenName.trim()}
            loading={createToken.isPending}
            className="max-sm:w-full"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Create key</span>
          </Button>
        </form>

        {createdToken && (
          <div
            role="status"
            className="space-y-2 rounded-[var(--radius-md)] border border-warning/40 bg-warning-soft p-3"
          >
            <p className="text-sm font-medium text-ink">
              Copy this key now — you will not be able to see it again.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <code className="min-w-0 overflow-x-auto rounded-[var(--radius-sm)] bg-surface-subtle px-2 py-1 font-mono text-xs text-ink sm:flex-1">
                {createdToken.token}
              </code>
              <div className="flex items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleCopyToken(createdToken.token)}
                >
                  {copiedToken ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Copy</span>
                    </>
                  )}
                </Button>
                <Button size="sm" variant="ghost" onClick={onDismiss}>
                  Dismiss
                </Button>
              </div>
            </div>
          </div>
        )}

        {tokensLoading ? (
          <div className="flex items-center gap-2 text-xs text-ink-secondary">
            <Spinner size="sm" />
            <span>Loading keys…</span>
          </div>
        ) : activeTokens.length === 0 ? (
          <p className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
            No agent keys yet.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {activeTokens.map((token) => (
              <li
                key={token.id}
                className="flex items-center justify-between gap-2 py-2 text-sm pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:text-[length:var(--tb-text-body)]"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex h-5 items-center gap-2 pointer-coarse:h-auto">
                    <span className="truncate font-medium text-ink">{token.name}</span>
                    <Badge variant="neutral" className="font-mono">
                      {token.prefix}…
                    </Badge>
                  </div>
                  <div className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                    Created {formatRelativeTime(token.createdAt)} ·{" "}
                    {token.lastUsedAt ? `Last used ${formatRelativeTime(token.lastUsedAt)}` : "Never used"}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-danger! hover:bg-danger-soft! hover:text-danger! pointer-coarse:-mr-3"
                  onClick={() => setRevokeTarget(token)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Revoke</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <Dialog open={Boolean(revokeTarget)} onOpenChange={(open) => !open && setRevokeTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke agent key</DialogTitle>
            <DialogDescription>
              Revoking <span className="font-medium text-ink">{revokeTarget?.name}</span> will immediately
              reject any agent or script using it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRevokeTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={revokeToken.isPending}
              onClick={() => void handleConfirmRevoke()}
            >
              Revoke key
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
