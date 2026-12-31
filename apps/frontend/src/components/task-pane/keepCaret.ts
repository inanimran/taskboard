import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";

/** Fields on screen by the key of their draft, which note where their cursor is. */
const fields = new Map<string, () => void>();

/**
 * Called right before something is added behind the text of a field, such as the link to a file that has
 * arrived. A browser throws the cursor to the end of any text that is not typed.
 */
export function keepCaret(key: string): void {
  fields.get(key)?.();
}

/** Puts the cursor back after what `keepCaret` announced for the field with this draft. */
export function useKeepCaret(ref: RefObject<HTMLTextAreaElement | null>, key: string, text: string): void {
  const kept = useRef<[start: number, end: number] | null>(null);
  useEffect(() => {
    const note = () => {
      const field = ref.current;
      if (!field || document.activeElement !== field) return;
      kept.current = [field.selectionStart, field.selectionEnd];
      // Should no other text come after all, the place must not wait for the next one that is typed.
      setTimeout(() => {
        kept.current = null;
      });
    };
    fields.set(key, note);
    return () => {
      if (fields.get(key) === note) fields.delete(key);
    };
  }, [ref, key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the cursor moves whenever the text does
  useLayoutEffect(() => {
    const caret = kept.current;
    kept.current = null;
    if (caret) ref.current?.setSelectionRange(...caret);
  }, [ref, text]);
}
