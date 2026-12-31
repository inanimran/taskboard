import { useEffect, useRef, useSyncExternalStore } from "react";
import { sizeText } from "../../../lib/files";
import { isActive, uploadMessage } from "../../../lib/uploadQueue";
import { useOpenTask } from "../../../lib/useOpenTask";
import { useScope } from "../../../lib/workspace";
import { useToast } from "../../../ui";
import { saveFailureToast } from "../saving";
import { onLinkKept, uploads, useLeaveGuard } from "./uploads";

/** Tells about uploads that need the person while their task is not open. In the pane they say so themselves. */
export function UploadNotices({ openTask: shown }: { openTask: string | undefined }) {
  const { key: scope } = useScope();
  const { toast, dismiss } = useToast();
  const { openTask } = useOpenTask();
  const all = useSyncExternalStore(uploads.subscribe, uploads.all);
  useLeaveGuard();
  useEffect(() => onLinkKept((failure) => toast(saveFailureToast(failure))), [toast]);
  const told = useRef(new Map<string, string>());

  useEffect(() => {
    for (const upload of all) {
      const { id, taskId, task, state, place } = upload;
      if (upload.scope !== scope || isActive(upload) || state === "interrupted") {
        told.current.delete(id);
        continue;
      }
      if (shown === taskId || shown === task) {
        if (told.current.delete(id)) dismiss(`upload:${id}`);
        continue;
      }
      if (told.current.get(id) === state) continue;
      told.current.set(id, state);
      const comment = place.startsWith("edit:") ? place.slice("edit:".length) : null;
      toast({
        id: `upload:${id}`,
        title: uploadMessage(upload, sizeText),
        description: `For ${task}. Open the task to go on.`,
        variant: "danger",
        action: { label: "Open", onClick: () => openTask(task, comment ? { comment } : {}) },
      });
    }
  }, [all, scope, shown, toast, dismiss, openTask]);
  return null;
}
