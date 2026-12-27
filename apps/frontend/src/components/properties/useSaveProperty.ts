import type { BoardProperty, PropertyValue, Task } from "@taskboard/client";
import { useTaskActions } from "../../lib/useTaskActions";

/** Saves one property value on a task, with Undo. Resolves to whether that worked. */
export function useSaveProperty(task: Task, property: BoardProperty) {
  const { setProperty } = useTaskActions();
  return (value: PropertyValue | null) => setProperty(task, property, value);
}
