import type { BoardProperty, PropertyValue, Task } from "@taskboard/client";
import { useCallback } from "react";
import { errorMessage } from "../../api/client";
import { useUpdateTask } from "../../api/hooks";
import { useToast } from "../../ui";

/** Saves one property value on a task, reporting failures as a toast. */
export function useSaveProperty(task: Task, property: BoardProperty) {
  const updateTask = useUpdateTask();
  const { toast } = useToast();
  return useCallback(
    async (value: PropertyValue | null): Promise<boolean> => {
      try {
        await updateTask.mutateAsync({
          idOrKey: task.id,
          patch: { properties: { [property.id]: value } },
        });
        return true;
      } catch (err) {
        toast({
          title: `Could not update ${property.name}`,
          description: errorMessage(err, "Failed to save the property."),
          variant: "danger",
          group: {
            key: "failed:property",
            title: (count) => `Could not update ${count} properties`,
          },
        });
        return false;
      }
    },
    [property.id, property.name, task.id, toast, updateTask],
  );
}
