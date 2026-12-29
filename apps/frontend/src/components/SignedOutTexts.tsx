import { closeSignedOutTexts, copiedSignedOutTexts, useSignedOut } from "../lib/signedOutTexts";
import { UnsavedTextsDialog } from "./AccessLostDialog";

/** On the sign-in page, for somebody whose session ended while they typed: every text, to copy without signing in. */
export function SignedOutTexts() {
  const ended = useSignedOut();
  if (!ended || ended.elsewhere || ended.seen || ended.texts.length === 0) return null;
  return (
    <UnsavedTextsDialog
      title="You were signed out"
      description="Your session ended, or an admin changed your account. Your unsaved text is still here. Copy anything you want to keep."
      texts={ended.texts}
      note="It comes back when you sign in again as the same person. Nobody sees it here once you close this tab."
      closeLabel="Go to sign in"
      onCopied={copiedSignedOutTexts}
      onClose={closeSignedOutTexts}
    />
  );
}
