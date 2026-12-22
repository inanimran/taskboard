/**
 * Copies text, or text that is still loading. Browsers only allow copying right after a click or key, so
 * a promise is handed to the clipboard at once where that is possible. Over plain http there is no
 * Clipboard API, and `execCommand` is used once the text is there.
 */
export async function copyText(source: string | Promise<string>): Promise<void> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (typeof source === "string") {
    if (clipboard?.writeText) {
      try {
        await clipboard.writeText(source);
        return;
      } catch {
        // Fall through to execCommand on a denied Clipboard API.
      }
    }
    copyWithCommand(source);
    return;
  }

  if (clipboard?.write && typeof ClipboardItem !== "undefined") {
    try {
      const blob = source.then((text) => new Blob([text], { type: "text/plain" }));
      await clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return;
    } catch {
      // Denied, or the text failed to load; then waiting for it below throws the reason.
    }
  }
  const text = await source;
  try {
    copyWithCommand(text);
  } catch {
    throw new CopyBlockedError(text);
  }
}

/** The text arrived too late for the browser to allow copying it. Another click can still copy `text`. */
export class CopyBlockedError extends Error {
  constructor(readonly text: string) {
    super("Clipboard access is blocked by this browser.");
  }
}

function copyWithCommand(text: string): void {
  if (typeof document === "undefined" || !document.body) {
    throw new Error("Clipboard is unavailable in this environment.");
  }

  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Mount inside an open modal/dialog if present so Radix FocusScope does not steal focus back.
  const container =
    (active?.closest('[role="dialog"], [data-tb-overlay="true"]') as HTMLElement | null) ?? document.body;

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";

  container.appendChild(textarea);
  textarea.focus({ preventScroll: true });
  textarea.select();
  textarea.setSelectionRange(0, text.length);

  // A menu that is closing can take focus from the field, so the text is also set on the event itself.
  const onCopy = (event: ClipboardEvent) => {
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener("copy", onCopy, { capture: true });
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {
    copied = false;
  } finally {
    document.removeEventListener("copy", onCopy, { capture: true });
    textarea.remove();
    active?.focus({ preventScroll: true });
  }

  if (!copied) {
    throw new Error("Clipboard access is blocked by this browser.");
  }
}
