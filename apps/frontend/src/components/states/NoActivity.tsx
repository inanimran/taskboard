import { Link } from "@tanstack/react-router";
import { useWorkspaceParams } from "../../lib/workspace";
import { Button } from "../../ui";
import { PageState } from "./PageState";

/** An activity feed without entries: nothing happened yet, or nothing that passes the filters. */
export function NoActivity({ filtered, onClear }: { filtered: boolean; onClear: () => void }) {
  const params = useWorkspaceParams();
  if (filtered) {
    return (
      <PageState
        title="No changes match these filters."
        action={<Button onClick={onClear}>Show everything</Button>}
      />
    );
  }
  return (
    <PageState
      title="Nothing has changed yet."
      description="Every change to your tasks appears here, whether you or an agent made it."
      action={
        <Link
          to="/$workspaceSlug/settings/keys"
          params={params}
          hash="mcp"
          className="text-sm text-accent hover:underline"
        >
          Connect an agent in Settings
        </Link>
      }
    />
  );
}
