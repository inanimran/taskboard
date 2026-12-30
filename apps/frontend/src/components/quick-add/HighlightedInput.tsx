import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from "react";
import { cn } from "../../lib/cn";
import type { QuickAddToken, QuickAddTokenKind, UnknownLabel } from "../../lib/quickAdd";

export interface HighlightedInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> {
  value: string;
  /** `isNew`: the whole text was selected and replaced, so nothing of it is left. */
  onValueChange: (value: string, isNew: boolean) => void;
  tokens: QuickAddToken[];
  unknownLabels: UnknownLabel[];
  /** Token kinds that were recognised but will not be applied, drawn struck through. */
  ignoredKinds?: QuickAddTokenKind[];
  /** Height, padding and font size, shared by the input and its highlight layer so glyphs line up. */
  textClassName: string;
  /** Classes for the wrapper. */
  containerClassName?: string;
}

const TOKEN_CLS = "rounded-[3px] bg-accent-soft text-accent shadow-[0_0_0_1px_var(--color-accent-soft)]";
const IGNORED_CLS = "text-ink-muted line-through";
const UNKNOWN_CLS =
  "text-ink-secondary underline decoration-ink-muted decoration-dashed underline-offset-[3px]";

/** The text with recognised tokens wrapped in tinted spans. */
function highlight(
  value: string,
  tokens: QuickAddToken[],
  unknown: UnknownLabel[],
  ignored: QuickAddTokenKind[],
): ReactNode[] {
  const marks = [
    ...tokens.map((t) => ({
      start: t.start,
      end: t.end,
      cls: ignored.includes(t.kind) ? IGNORED_CLS : TOKEN_CLS,
    })),
    ...unknown.map((u) => ({ start: u.start, end: u.end, cls: UNKNOWN_CLS })),
  ].sort((a, b) => a.start - b.start);
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const mark of marks) {
    if (mark.start > cursor) nodes.push(value.slice(cursor, mark.start));
    nodes.push(
      <span key={mark.start} className={mark.cls}>
        {value.slice(mark.start, mark.end)}
      </span>,
    );
    cursor = mark.end;
  }
  nodes.push(value.slice(cursor));
  return nodes;
}

/**
 * A text input whose recognised quick-add tokens are tinted as you type. The input's own text is
 * transparent (caret and selection stay native); a mirrored layer behind it draws the coloured text
 * and follows its horizontal scroll.
 */
export const HighlightedInput = forwardRef<HTMLInputElement, HighlightedInputProps>(function HighlightedInput(
  {
    value,
    onValueChange,
    tokens,
    unknownLabels,
    ignoredKinds = [],
    textClassName,
    containerClassName,
    className,
    onScroll,
    onSelect,
    onKeyDown,
    ...props
  },
  ref,
) {
  const inputRef = useRef<HTMLInputElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => inputRef.current as HTMLInputElement);

  const replacesAllRef = useRef(false);
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const onBeforeInput = () => {
      const { value: text, selectionStart, selectionEnd } = input;
      replacesAllRef.current = text !== "" && selectionStart === 0 && selectionEnd === text.length;
    };
    input.addEventListener("beforeinput", onBeforeInput);
    return () => input.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  const syncScroll = () => {
    if (mirrorRef.current && inputRef.current) mirrorRef.current.scrollLeft = inputRef.current.scrollLeft;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-sync whenever the text changes.
  useLayoutEffect(syncScroll, [value]);

  return (
    <div className={cn("relative min-w-0 flex-1", containerClassName)}>
      <div
        aria-hidden="true"
        className={cn("pointer-events-none absolute inset-0 flex items-center text-ink", textClassName)}
      >
        {/* Inside the padding, where the input cuts its own text off too. */}
        <div ref={mirrorRef} className="min-w-0 flex-1 overflow-hidden whitespace-pre">
          <span className="pr-4">{highlight(value, tokens, unknownLabels, ignoredKinds)}</span>
        </div>
      </div>
      <input
        ref={inputRef}
        value={value}
        onChange={(event) => {
          onValueChange(event.target.value, replacesAllRef.current);
          replacesAllRef.current = false;
        }}
        onScroll={(event) => {
          syncScroll();
          onScroll?.(event);
        }}
        onSelect={(event) => {
          syncScroll();
          onSelect?.(event);
        }}
        onKeyDown={(event) => {
          // Keys pressed while an input method composes a word belong to it.
          if (!event.nativeEvent.isComposing) onKeyDown?.(event);
        }}
        autoComplete="off"
        spellCheck={false}
        className={cn(
          "relative block w-full bg-transparent text-transparent caret-ink outline-none placeholder:text-ink-muted",
          "selection:bg-accent/25",
          textClassName,
          className,
        )}
        {...props}
      />
    </div>
  );
});
