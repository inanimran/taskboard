/** Focuses a field now, or shortly after if it was still disabled by an in-flight request. */
export function focusField(element: HTMLInputElement | null): void {
  if (!element) return;
  element.focus();
  if (document.activeElement === element) return;
  let attempts = 0;
  const retry = () => {
    if (!element.isConnected || document.activeElement === element) return;
    element.focus();
    if (document.activeElement === element) return;
    attempts += 1;
    if (attempts < 20) window.setTimeout(retry, 25);
  };
  window.setTimeout(retry, 0);
}
