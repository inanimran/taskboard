import type { AdminUser } from "@taskboard/client";
import { Key, Link2, MoreHorizontal, Pencil, Power, Shield } from "lucide-react";
import type { PersonActions } from "../../../lib/peopleLogic";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../ui";

export type PersonMenuHandlers = {
  onEdit: (user: AdminUser) => void;
  onRole: (user: AdminUser) => void;
  onPassword: (user: AdminUser) => void;
  onResetLink: (user: AdminUser) => void;
  onKeys: (user: AdminUser) => void;
  onTurnOff: (user: AdminUser) => void;
  onTurnOn: (user: AdminUser) => void;
};

export function PersonMenu({
  user,
  actions,
  keyCount,
  handlers,
  className,
}: {
  user: AdminUser;
  actions: PersonActions;
  keyCount: number;
  handlers: PersonMenuHandlers;
  className?: string;
}) {
  const icon = "h-3.5 w-3.5 shrink-0 text-ink-muted";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          aria-label={`Actions for ${user.username}`}
          data-person-menu={user.id}
          className={className}
        >
          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => handlers.onEdit(user)}>
          <Pencil className={icon} aria-hidden="true" />
          <span>Edit details…</span>
        </DropdownMenuItem>
        {actions.role && (
          <DropdownMenuItem onSelect={() => handlers.onRole(user)}>
            <Shield className={icon} aria-hidden="true" />
            <span>{user.role === "admin" ? "Make member…" : "Make admin…"}</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => handlers.onPassword(user)}>
          <Key className={icon} aria-hidden="true" />
          <span>Set password…</span>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!actions.resetLink} onSelect={() => handlers.onResetLink(user)}>
          <Link2 className={icon} aria-hidden="true" />
          <span>Create reset link</span>
          {actions.resetLinkDisabledReason && (
            <span className="ml-auto text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              {actions.resetLinkDisabledReason}
            </span>
          )}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => handlers.onKeys(user)}>
          <Key className={icon} aria-hidden="true" />
          <span>Agent keys{keyCount > 0 ? ` (${keyCount})` : ""}…</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {actions.turnOn ? (
          <DropdownMenuItem onSelect={() => handlers.onTurnOn(user)}>
            <Power className={icon} aria-hidden="true" />
            <span>Turn on</span>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem danger onSelect={() => handlers.onTurnOff(user)}>
            <Power className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Turn off…</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
