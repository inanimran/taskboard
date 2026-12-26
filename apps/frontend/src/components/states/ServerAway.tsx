import { APP_NAME } from "../../lib/appName";
import { Button } from "../../ui";
import { PageState } from "./PageState";

export interface ServerAwayProps {
  /** Checks the server immediately instead of waiting for the next retry. */
  onRetry: () => void;
  /** True while a manual retry is in flight. */
  retrying?: boolean;
}

/** Shown when the server cannot be reached; the login page is only for a real 401. */
export function ServerAway({ onRetry, retrying = false }: ServerAwayProps) {
  return (
    <PageState
      title={`Cannot reach your ${APP_NAME} server.`}
      description="Trying again every few seconds."
      action={
        <Button variant="primary" loading={retrying} onClick={onRetry}>
          Try now
        </Button>
      }
    />
  );
}
