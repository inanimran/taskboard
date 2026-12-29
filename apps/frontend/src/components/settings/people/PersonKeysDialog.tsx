import type { ListedApiToken, PublicUser } from "@taskboard/client";
import { useState } from "react";
import { errorMessage } from "../../../api/client";
import { useRevokeToken } from "../../../api/hooks";
import { formatRelativeTime } from "../../../lib/date";
import {
  Badge,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Spinner,
  useToast,
} from "../../../ui";

export function PersonKeysDialog({
  user,
  tokens,
  loading,
  failed,
  retrying,
  onRetry,
  onClose,
}: {
  user: Pick<PublicUser, "id" | "username"> | null;
  tokens: ListedApiToken[] | undefined;
  loading: boolean;
  failed: boolean;
  retrying: boolean;
  onRetry: () => void;
  onClose: () => void;
}) {
  const revoke = useRevokeToken();
  const { toast } = useToast();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const active = (tokens ?? []).filter((token) => token.userId === user?.id && token.revokedAt === null);
  const showLoading = (loading || retrying) && !tokens;

  const close = () => {
    setConfirmingId(null);
    onClose();
  };

  const revokeKey = async (token: ListedApiToken) => {
    try {
      await revoke.mutateAsync(token.id);
      setConfirmingId(null);
      toast({ title: `Revoked key "${token.name}"` });
    } catch (err) {
      toast({
        title: "Could not revoke the key",
        description: errorMessage(err, "Failed to revoke the key."),
        variant: "danger",
      });
    }
  };

  return (
    <Dialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      {user && (
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="break-words">Agent keys for {user.username}</DialogTitle>
            <DialogDescription>
              Revoking a key stops any agent or script using it right away.
            </DialogDescription>
          </DialogHeader>
          {showLoading ? (
            <div className="flex items-center gap-2 text-sm text-ink-secondary">
              <Spinner size="sm" />
              <span>Loading keys…</span>
            </div>
          ) : failed && !tokens ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p
                role="alert"
                className="text-sm text-danger pointer-coarse:text-[length:var(--tb-text-body)]"
              >
                Could not load agent keys.
              </p>
              <Button size="sm" variant="secondary" loading={retrying} onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : active.length === 0 ? (
            <p className="text-sm text-ink-muted pointer-coarse:text-[length:var(--tb-text-body)]">
              {user.username} has no active agent keys.
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {active.map((token) => {
                const confirming = confirmingId === token.id;
                return (
                  <li
                    key={token.id}
                    className={
                      confirming
                        ? "flex flex-col gap-2 py-2 first:pt-0 last:pb-0"
                        : "flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0 pointer-coarse:min-h-[var(--tb-row-h)]"
                    }
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className="truncate text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
                          title={token.name}
                        >
                          {token.name}
                        </span>
                        <Badge variant="neutral" className="font-mono">
                          {token.prefix}…
                        </Badge>
                      </div>
                      <div className="mt-0.5 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                        Created {formatRelativeTime(token.createdAt)} ·{" "}
                        {token.lastUsedAt
                          ? `Last used ${formatRelativeTime(token.lastUsedAt)}`
                          : "Never used"}
                      </div>
                    </div>
                    {confirming ? (
                      <div className="flex items-center justify-end gap-2">
                        <Button size="sm" variant="ghost" autoFocus onClick={() => setConfirmingId(null)}>
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          loading={revoke.isPending}
                          onClick={() => void revokeKey(token)}
                        >
                          Revoke key
                        </Button>
                      </div>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger! hover:bg-danger-soft! hover:text-danger!"
                        onClick={() => setConfirmingId(token.id)}
                      >
                        Revoke
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <DialogFooter>
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      )}
    </Dialog>
  );
}
