import { type RefObject, useLayoutEffect } from "react";

const SUPPORTS_FIELD_SIZING =
  typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content");

/** Grows a textarea with its text where the browser doesn't do that itself. Returns the same ref. */
export function useAutosize(ref: RefObject<HTMLTextAreaElement | null>, text: string) {
  useLayoutEffect(() => {
    void text;
    const el = ref.current;
    if (SUPPORTS_FIELD_SIZING || !el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [ref, text]);
  return ref;
}
