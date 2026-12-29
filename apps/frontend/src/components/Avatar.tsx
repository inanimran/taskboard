import { avatarInitials, avatarTone, offSuffix } from "../lib/assigning";
import { cn } from "../lib/cn";

export type AvatarUser = { id: string; username: string; disabled?: boolean; removed?: boolean };

const SIZES = { sm: "h-4 w-4", md: "h-5 w-5" } as const;

export function avatarToneClass(user: AvatarUser): string {
  if (user.disabled) return "border border-dashed border-border bg-surface-subtle text-ink-muted";
  return cn("border", `tb-avatar-tone-${avatarTone(user.id)}`);
}

/** A calm initials badge. Degrades to a dashed muted circle for people who are turned off or left. */
export function Avatar({
  user,
  size = "md",
  label,
  title,
  className,
}: {
  user: AvatarUser;
  size?: keyof typeof SIZES;
  /** Screen reader name when the avatar carries meaning alone, e.g. "Assigned to alice". */
  label?: string;
  title?: string;
  className?: string;
}) {
  const text = avatarInitials(user.username);
  const name = title ?? `${user.username}${offSuffix(user)}`;
  return (
    <span
      role="img"
      aria-label={label ?? name}
      title={name}
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full align-middle",
        SIZES[size],
        avatarToneClass(user),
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
          {text}
        </text>
      </svg>
    </span>
  );
}

const UNSET_SIZES = { xs: "h-3.5 w-3.5", sm: "h-4 w-4", md: "h-5 w-5" } as const;

/** The dashed person outline for an unassigned task. */
export function UnassignedIcon({
  size = "md",
  title = "Unassigned",
  className,
}: {
  size?: keyof typeof UNSET_SIZES;
  title?: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full text-ink-muted align-middle",
        UNSET_SIZES[size],
        className,
      )}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false" className="block h-full w-full">
        <circle
          cx="10"
          cy="10"
          r="8.75"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.55"
          strokeWidth="1.25"
          strokeDasharray="2.6 2.2"
        />
        <circle cx="10" cy="8" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.25" />
        <path
          d="M6.2 14.4 C6.8 12.4 8.2 11.6 10 11.6 C11.8 11.6 13.2 12.4 13.8 14.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
      </svg>
    </span>
  );
}
