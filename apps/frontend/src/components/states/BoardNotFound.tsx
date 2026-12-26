import { useNavigate } from "@tanstack/react-router";
import { Button } from "../../ui";
import { PageState } from "./PageState";

export function BoardNotFound() {
  const navigate = useNavigate();
  return (
    <PageState
      title="This board does not exist or was deleted."
      description="You can restore it from Trash within 30 days."
      action={
        <Button variant="primary" onClick={() => void navigate({ to: "/trash" })}>
          Open Trash
        </Button>
      }
    />
  );
}
