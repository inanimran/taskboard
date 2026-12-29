import type { Workspace } from "@taskboard/client";
import { avatarTone } from "../lib/assigning";
import { cn } from "../lib/cn";
import { workspaceInitials } from "../lib/workspaceLogic";

const SIZES = { xs: "h-4 w-4", sm: "h-[18px] w-[18px]", md: "h-5 w-5", lg: "h-6 w-6" } as const;

/** A workspace's initials on a square, in the same calm tones as people, who are circles. */
export function WorkspaceMark({
  workspace,
  size = "md",
  className,
}: {
  workspace: Pick<Workspace, "id" | "name"> & { archivedAt?: string | null };
  size?: keyof typeof SIZES;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-sm)] border align-middle",
        SIZES[size],
        workspace.archivedAt
          ? "border-dashed border-border bg-surface-subtle text-ink-muted"
          : `tb-avatar-tone-${avatarTone(workspace.id)}`,
        className,
      )}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false" className="block h-full w-full">
        <text
          x="10"
          y="10.4"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          fontFamily="var(--tb-font-sans)"
          fontSize="8.5"
          fontWeight="600"
          letterSpacing="-0.02em"
        >
          {workspaceInitials(workspace.name)}
        </text>
      </svg>
    </span>
  );
}
