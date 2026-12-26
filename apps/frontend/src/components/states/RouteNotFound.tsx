import { useNavigate } from "@tanstack/react-router";
import { Button } from "../../ui";
import { PageState } from "./PageState";

export function RouteNotFound() {
  const navigate = useNavigate();
  return (
    <PageState
      title="There is no page here."
      description="The address may be wrong, or the page has moved."
      action={
        <Button variant="primary" onClick={() => void navigate({ to: "/" })}>
          Go to Home
        </Button>
      }
    />
  );
}
