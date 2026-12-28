import type { UserLink } from "@taskboard/client";
import { useState } from "react";
import { errorMessage } from "../../../api/client";
import { useRevokeUserLink } from "../../../api/hooks";
import { formatLinkExpiry, roleLabel } from "../../../lib/peopleLogic";
import { Badge, Button, useToast } from "../../../ui";
import { CARD_CLASS, CARD_TITLE_CLASS } from "../formStyles";

export function OpenLinksSection({
  links,
  usernames,
}: {
  links: UserLink[];
  usernames: Map<string, string>;
}) {
  const revoke = useRevokeUserLink();
  const { toast } = useToast();
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const handleRevoke = async (id: string) => {
    setRevokingId(id);
    try {
      await revoke.mutateAsync(id);
      toast({ title: "Revoked open link" });
    } catch (err) {
      toast({
        title: "Could not revoke the link",
        description: errorMessage(err, "Failed to revoke the link."),
        variant: "danger",
      });
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section className={CARD_CLASS}>
      <div className="mb-2 flex items-baseline gap-1.5">
        <h2 className={CARD_TITLE_CLASS}>Open links</h2>
        <span className="text-xs tabular-nums text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
          {links.length}
        </span>
      </div>
      <ul className="divide-y divide-border">
        {links.map((link) => {
          const creator = usernames.get(link.createdByUserId) ?? "someone";
          const target = link.userId ? (usernames.get(link.userId) ?? "someone") : "someone";
          return (
            <li
              key={link.id}
              className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0 pointer-coarse:min-h-[var(--tb-row-h)]"
            >
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 items-center gap-1.5">
                  {link.kind === "invite" ? (
                    <>
                      <span className="shrink-0 text-sm font-medium text-ink pointer-coarse:text-[length:var(--tb-text-body)]">
                        Invite
                      </span>
                      <Badge variant="neutral">{roleLabel(link.role ?? "member")}</Badge>
                    </>
                  ) : (
                    <span
                      className="truncate text-sm text-ink pointer-coarse:text-[length:var(--tb-text-body)]"
                      title={`Password reset for ${target}`}
                    >
                      Password reset for <strong className="font-medium">{target}</strong>
                    </span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                  Created by {creator} · {formatLinkExpiry(link.expiresAt)}
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="text-danger! hover:bg-danger-soft! hover:text-danger!"
                loading={revokingId === link.id}
                onClick={() => void handleRevoke(link.id)}
              >
                Revoke
              </Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
