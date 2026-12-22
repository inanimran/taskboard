import type { ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "../../ui";
import { PageState } from "./PageState";

function technicalText(error: unknown): string {
  if (error instanceof Error) return error.stack || error.message;
  return String(error);
}

/** Router error boundary for a crashed page; the app frame and navigation stay usable. */
export function RouteCrash({ error }: ErrorComponentProps) {
  return (
    <PageState
      title="This page stopped working. Your saved tasks are not affected."
      description="Reload to try again."
      action={
        <Button variant="primary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      }
    >
      <details className="mt-4 max-w-full text-xs text-ink-muted">
        <summary className="cursor-pointer select-none hover:text-ink">Technical details</summary>
        <pre className="mt-1 max-w-full overflow-x-auto whitespace-pre-wrap break-words text-xs text-ink-secondary">
          {technicalText(error)}
        </pre>
      </details>
    </PageState>
  );
}
