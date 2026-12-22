import type { ReactNode } from "react";
import { StageIcon } from "../StageIcon";

const TONES = {
  default: "text-base font-semibold text-ink",
  danger: "text-base font-semibold text-danger",
  quiet: "text-sm font-medium text-ink-secondary",
};

/** Name, plain count, and at most one quiet action on the right. */
export function SectionHeading({
  title,
  count,
  tone = "default",
  note,
  action,
}: {
  title: ReactNode;
  count: number;
  /** `quiet` is for what stands above the day, so the day's own headings stay the strongest. */
  tone?: keyof typeof TONES;
  note?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-2 flex h-6 items-center gap-2">
      <h2 className={TONES[tone]}>{title}</h2>
      <span className="text-xs text-ink-muted tabular-nums">{count}</span>
      {note && <span className="truncate text-xs text-ink-muted">{note}</span>}
      {action && <div className="ml-auto flex shrink-0">{action}</div>}
    </div>
  );
}

/** The green check a finished task shows where the block has no circle or box of its own. */
export const DoneMark = () => <StageIcon index={0} count={0} done className="tb-check-pop" />;

export const CARD = "overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface";
