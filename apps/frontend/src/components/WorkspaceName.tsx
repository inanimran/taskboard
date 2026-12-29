import type { Workspace } from "@taskboard/client";
import type { ReactNode } from "react";

/**
 * A workspace in a list. When another one has the same name, the whole address stands below it: however
 * it was cut, the part that differs could be missing.
 */
export function WorkspaceName({
  workspace,
  isClashing,
  children,
}: {
  workspace: Pick<Workspace, "name" | "slug">;
  isClashing: boolean;
  /** The name as it is to be shown, such as with a match marked. */
  children?: ReactNode;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className="block truncate" title={workspace.name}>
        {children ?? workspace.name}
      </span>
      {isClashing && (
        <span className="block break-all font-mono text-xs font-normal text-ink-muted">
          /{workspace.slug}
        </span>
      )}
    </span>
  );
}
