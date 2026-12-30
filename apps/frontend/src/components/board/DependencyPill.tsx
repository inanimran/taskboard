import type { Task } from "@taskboard/client";
import { Link2 } from "lucide-react";
import { cn } from "../../lib/cn";
import { PILL_CLASS } from "../../ui/Badge";

/**
 * Neutral pill on cards and list rows while a task waits for open dependencies. "WEB-3" for one,
 * "2 tasks" for more, with the titles on hover. Nothing when nothing is open.
 */
export function DependencyPill({
  task,
  className,
  labelClassName,
}: {
  task: Task;
  className?: string;
  labelClassName?: string;
}) {
  const open = task.dependsOn.filter((dep) => dep.status === "open");
  const count = task.openDependencies;
  if (count <= 0) return null;
  const only = count === 1 ? open[0] : undefined;
  const label = only ? only.identifier : count === 1 ? "1 task" : `${count} tasks`;
  const titles = open.map((dep) => dep.title?.trim() || dep.identifier);
  return (
    <span
      title={titles.length > 0 ? titles.join("\n") : label}
      className={cn(PILL_CLASS, "min-w-0 border-border bg-surface-subtle text-ink-secondary", className)}
    >
      <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">Waiting for </span>
      <span className={cn("truncate tabular-nums", labelClassName)}>{label}</span>
    </span>
  );
}
