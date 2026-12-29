import { MoreHorizontal } from "lucide-react";
import { type ComponentType, type ReactNode, useRef } from "react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../../ui";

export type RowMenuItem = {
  label: ReactNode;
  icon: ComponentType<{ className?: string }>;
  onSelect: () => void;
  danger?: boolean;
  /** Why it cannot be chosen now, shown beside it. */
  disabledReason?: string | null;
  /** It does its work at once; everything else opens a dialog, which takes the focus itself. */
  instant?: boolean;
};

/** The "…" menu of a row in Settings. `items` are groups with a line between them. */
export function RowMenu({
  id,
  name,
  items,
  className,
}: {
  /** What `focusRow` finds it by. */
  id: string;
  name: string;
  items: ReadonlyArray<readonly RowMenuItem[]>;
  className?: string;
}) {
  const dialogTakesFocus = useRef(false);
  const groups = items.filter((group) => group.length > 0);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) dialogTakesFocus.current = false;
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          aria-label={`Actions for ${name}`}
          data-row-menu={id}
          className={className}
        >
          <MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          if (!dialogTakesFocus.current) return;
          dialogTakesFocus.current = false;
          event.preventDefault();
        }}
      >
        {groups.map((group, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the groups of one menu never change places
          <div key={index}>
            {index > 0 && <DropdownMenuSeparator />}
            {group.map(({ label, icon: Icon, onSelect, danger = false, disabledReason, instant }, at) => (
              <DropdownMenuItem
                // biome-ignore lint/suspicious/noArrayIndexKey: nor do the items of a group
                key={at}
                danger={danger}
                disabled={Boolean(disabledReason)}
                onSelect={() => {
                  dialogTakesFocus.current = !instant;
                  onSelect();
                }}
              >
                <Icon className={danger ? "h-3.5 w-3.5 shrink-0" : "h-3.5 w-3.5 shrink-0 text-ink-muted"} />
                <span>{label}</span>
                {disabledReason && (
                  <span className="ml-auto pl-3 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                    {disabledReason}
                  </span>
                )}
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Gives the focus back to a row's menu after the dialog it opened. Phones have a second, hidden row. */
export function focusRow(id: string): void {
  requestAnimationFrame(() => {
    const triggers = [...document.querySelectorAll<HTMLElement>(`[data-row-menu="${CSS.escape(id)}"]`)];
    triggers.find((trigger) => trigger.getClientRects().length > 0)?.focus();
  });
}
