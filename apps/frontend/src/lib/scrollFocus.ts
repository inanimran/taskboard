/**
 * Lets the keyboard reach a box that scrolls sideways, under the name `label`. Not every browser does that
 * by itself. A box that has nothing to scroll is no stop. Returns how to end it.
 */
export function focusWhileScrollable(box: HTMLElement, label: string): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(() => {
    if (box.scrollWidth > box.clientWidth) {
      box.tabIndex = 0;
      box.setAttribute("role", "region");
      box.setAttribute("aria-label", label);
    } else {
      for (const name of ["tabindex", "role", "aria-label"]) box.removeAttribute(name);
    }
  });
  observer.observe(box);
  if (box.firstElementChild) observer.observe(box.firstElementChild);
  return () => observer.disconnect();
}
