import { useQueryClient } from "@tanstack/react-query";
import type { BoardProperty, PropertyValue, Task } from "@taskboard/client";
import {
  type KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useUpdateTask } from "../../api/hooks";
import { parsePropertyNumber, parsePropertyUrl, propertyInputValue } from "../../api/hooks/properties";
import { findTaskInCaches } from "../../api/hooks/taskCaches";
import { useTaskActions } from "../../lib/useTaskActions";
import { useToast } from "../../ui";
import { type AutosaveSession, openSession } from "../task-pane/autosave";
import { moveCaret } from "../task-pane/draftState";
import { pruneExpiredDraft, useDraftKey } from "../task-pane/drafts";
import { useTaskGone } from "../task-pane/taskGone";

export type ScalarProperty = BoardProperty & { type: "text" | "number" | "url" };

export interface ScalarEditorOptions {
  task: Task;
  property: ScalarProperty;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The editor shows its own errors, and what it is part of says when the task is gone. */
  inPane?: boolean;
  /** Called after the editor closed with Enter or Escape, so focus can return to its trigger. */
  onClosed?: () => void;
}

/**
 * The shared state of a text, number or URL property editor: its saved draft, the save in flight, a
 * value changed elsewhere while editing, and the input's focus and caret.
 */
export function useScalarEditor({
  task,
  property,
  open: startOpen,
  onOpenChange,
  inPane = false,
  onClosed,
}: ScalarEditorOptions) {
  const updateTask = useUpdateTask();
  const gone = useTaskGone();
  const { propertySaved } = useTaskActions();
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const skipBlurRef = useRef(false);
  const caretRef = useRef<[start: number, end: number] | null>(null);
  const [urlInvalid, setUrlInvalid] = useState(false);
  const [numberBad, setNumberBad] = useState(false);

  const raw = task.properties?.[property.id] as PropertyValue | undefined;
  const serverText = propertyInputValue(property, raw);
  const queryClient = useQueryClient();
  const draftKey = useDraftKey(`${task.id}:property:${property.id}`);
  const [session] = useState<AutosaveSession>(() => {
    pruneExpiredDraft(draftKey);
    return openSession(draftKey, serverText);
  });
  const view = useSyncExternalStore(session.subscribe, session.getView);
  const [editing, setEditing] = useState(() => {
    const initial = session.getView();
    return startOpen || initial.unsaved || initial.theirs !== null || initial.error !== null;
  });

  // An editor that is only open because of a draft leaves the focus alone.
  const quietRef = useRef(editing && !startOpen);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!editing || quietRef.current || !input) return;
    input.focus({ preventScroll: true });
    // Number fields have no caret to place, and a number is mostly replaced as a whole.
    if (input.type === "number") input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
  }, [editing]);

  // The row stays while it is edited, even if someone clears the value meanwhile.
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => onOpenChangeRef.current(editing), [editing]);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const focusOnCloseRef = useRef(false);
  useEffect(() => {
    if (editing || !focusOnCloseRef.current) return;
    focusOnCloseRef.current = false;
    onClosedRef.current?.();
  }, [editing]);

  useLayoutEffect(() => {
    session.handlers = {
      label: property.name,
      held: gone,
      save: async (next) => {
        let value: PropertyValue | null;
        if (property.type === "number") {
          const parsed = parsePropertyNumber(next);
          if (!parsed.ok) throw new Error("Enter a valid number");
          value = parsed.value;
        } else if (property.type === "url") {
          const parsed = parsePropertyUrl(next);
          if (!parsed.ok) throw new Error("Enter an http or https URL");
          value = parsed.value;
        } else {
          const text = next.trim();
          value = text ? text : null;
        }
        const before = findTaskInCaches(queryClient, task.id) ?? task;
        const saved = await updateTask.mutateAsync({
          idOrKey: task.id,
          patch: { properties: { [property.id]: value } },
        });
        propertySaved(before, saved, property);
        const savedValue = saved.properties?.[property.id] as PropertyValue | undefined;
        if (property.type === "number") {
          return typeof savedValue === "number" && Number.isFinite(savedValue) ? String(savedValue) : "";
        }
        return typeof savedValue === "string" ? savedValue : "";
      },
      currentValue: () => null,
      onFailed: ({ message, conflict, missing, visible }) => {
        if ((conflict || (missing && inPane)) && visible) return;
        toast({
          title: conflict ? `${property.name} changed elsewhere` : `Could not update ${property.name}`,
          description: conflict
            ? "Open the property to choose which value to keep."
            : `${message.replace(/\.?$/, ".")} Your text is kept.`,
          variant: "danger",
          group: {
            key: "failed:property",
            title: (count) => `Could not update ${count} properties`,
          },
        });
      },
    };
  });

  useEffect(() => session.attach(), [session]);

  useEffect(() => {
    const el = inputRef.current;
    const before = session.getView().text;
    const selection =
      el && document.activeElement === el ? ([el.selectionStart ?? 0, el.selectionEnd ?? 0] as const) : null;
    session.receive(serverText);
    const after = session.getView().text;
    if (!selection || after === before) return;
    const [start, end] = selection;
    caretRef.current = [moveCaret(before, after, start), moveCaret(before, after, end)];
  }, [session, serverText]);

  useLayoutEffect(() => {
    const caret = caretRef.current;
    caretRef.current = null;
    if (caret && inputRef.current?.value === view.text) inputRef.current.setSelectionRange(...caret);
  }, [view.text]);

  const numberInvalid =
    property.type === "number" &&
    (numberBad || (view.text.trim() !== "" && !parsePropertyNumber(view.text).ok));
  const invalid = property.type === "number" ? numberInvalid : property.type === "url" ? urlInvalid : false;

  const commit = async (): Promise<boolean> => {
    let text = session.getView().text;
    if (property.type === "number") {
      const parsed = parsePropertyNumber(text);
      if (numberBad || !parsed.ok) return false;
      const canonical = parsed.value === null ? "" : String(parsed.value);
      if (canonical !== text) {
        session.type(canonical);
        text = canonical;
      }
    } else if (property.type === "url") {
      const parsed = parsePropertyUrl(text);
      if (!parsed.ok) {
        setUrlInvalid(true);
        return false;
      }
      const canonical = parsed.value ?? "";
      if (canonical !== text) {
        session.type(canonical);
        text = canonical;
      }
    } else {
      const canonical = text.trim();
      if (canonical !== text) {
        session.type(canonical);
        text = canonical;
      }
    }
    setUrlInvalid(false);
    await session.commit();
    setNumberBad(false);
    const next = session.getView();
    return !(next.unsaved || next.error !== null || next.theirs !== null);
  };

  const commitAndClose = async (focusTrigger = false) => {
    const ok = await commit();
    if (ok) {
      focusOnCloseRef.current = focusTrigger;
      setEditing(false);
    }
    return ok;
  };

  // The task is back: save what was typed meanwhile, and close unless it is still being typed in.
  const wasGoneRef = useRef(gone);
  useEffect(() => {
    const isBack = wasGoneRef.current && !gone;
    wasGoneRef.current = gone;
    if (!isBack || !editing) return;
    if (document.activeElement === inputRef.current) void commit();
    else void commitAndClose();
  });

  const open = () => {
    quietRef.current = false;
    setNumberBad(false);
    if (
      property.type === "url" &&
      session.getView().text.trim() !== "" &&
      !parsePropertyUrl(session.getView().text).ok
    ) {
      setUrlInvalid(true);
    } else {
      setUrlInvalid(false);
    }
    setEditing(true);
  };

  const onChange = (text: string, badInput = false) => {
    setUrlInvalid(false);
    setNumberBad(property.type === "number" && badInput);
    session.type(text);
  };

  const onBlur = () => {
    if (skipBlurRef.current) {
      skipBlurRef.current = false;
      return;
    }
    void commitAndClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      void commitAndClose(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // A conflict needs an explicit choice, so Escape must leave the editor and notice open.
      if (session.getView().theirs !== null) return;
      skipBlurRef.current = true;
      session.revert();
      setUrlInvalid(false);
      setNumberBad(false);
      focusOnCloseRef.current = true;
      setEditing(false);
      event.currentTarget.blur();
    }
  };

  return {
    view: gone ? { ...view, error: null } : view,
    gone,
    inputRef,
    editing,
    invalid,
    open,
    onChange,
    onBlur,
    onKeyDown,
    commit,
    keepMine: session.keepMine,
    takeTheirs: session.takeTheirs,
  };
}
