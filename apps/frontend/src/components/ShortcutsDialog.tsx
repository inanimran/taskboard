import { Fragment, useSyncExternalStore } from "react";
import { useMultiUser } from "../api/hooks";
import { parseComboSteps, useRegisteredHotkeys } from "../lib/hotkeys";
import { currentPlace, onSurfaceChange } from "../lib/taskFocus";
import { TASK_ACTIONS, TASK_KEYS, worksIn } from "../lib/taskKeys";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Kbd } from "../ui";

const GROUP_ORDER = [
  "On a task",
  "Global",
  "Navigation",
  "Home",
  "Board",
  "List",
  "Calendar",
  "Activity",
  "Task pane",
];

export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const entries = useRegisteredHotkeys();
  const hasPaneEscape = entries.some((entry) => entry.group === "Task pane" && entry.combo === "escape");

  const place = useSyncExternalStore(onSurfaceChange, currentPlace);
  const multiUser = useMultiUser();

  const groups = new Map<string, Array<{ id: string; combo: string; other?: string; description: string }>>();
  // On other pages, those of the pane.
  groups.set(
    "On a task",
    TASK_ACTIONS.filter(
      (action) =>
        worksIn(action, place ?? "pane") && (multiUser || (action !== "assignee" && action !== "assignToMe")),
    ).map((action) => {
      const [combo, other]: readonly string[] = TASK_KEYS[action].keys;
      return { id: action, combo: combo ?? "", other, description: TASK_KEYS[action].label };
    }),
  );
  for (const entry of entries) {
    if (!entry.description) continue;
    const name = entry.group ?? "General";
    const list = groups.get(name) ?? [];
    list.push({ id: entry.id, combo: entry.combo, description: entry.description });
    groups.set(name, list);
  }

  const globalList = groups.get("Global") ?? [];
  globalList.push({
    id: "__static-escape",
    combo: "escape",
    description: hasPaneEscape ? "Close dialog" : "Close dialog or task pane",
  });
  groups.set("Global", globalList);

  const orderedGroupNames = [
    ...GROUP_ORDER.filter((name) => groups.has(name)),
    ...[...groups.keys()].filter((name) => !GROUP_ORDER.includes(name)),
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        tabIndex={-1}
        scrollable={false}
        className="min-[900px]:w-[760px] min-[900px]:max-w-[calc(100vw-48px)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Navigate and work without leaving the keyboard.</DialogDescription>
        </DialogHeader>
        <div
          tabIndex={-1}
          className="tb-menu-scroll -mr-4 min-h-0 max-h-[70vh] flex-1 overflow-y-auto pr-2 [scrollbar-gutter:stable]"
        >
          <div className="space-y-4 min-[900px]:columns-2 min-[900px]:gap-x-8 min-[900px]:space-y-0">
            {orderedGroupNames.map((groupName) => {
              const items = groups.get(groupName) ?? [];
              return (
                <section
                  key={groupName}
                  aria-label={groupName}
                  className="min-[900px]:mb-4 min-[900px]:break-inside-avoid"
                >
                  <h3 className="mb-1 text-2xs font-medium uppercase tracking-wider text-ink-muted">
                    {groupName}
                  </h3>
                  <div className="divide-y divide-border">
                    {items.map((item) => {
                      const stepCounts = new Map<string, number>();
                      const steps = parseComboSteps(item.combo).map((step) => {
                        const count = (stepCounts.get(step) ?? 0) + 1;
                        stepCounts.set(step, count);
                        return {
                          step,
                          key: `${item.id}-${step}-${count}`,
                          isFirst: stepCounts.size === 1 && count === 1,
                        };
                      });
                      return (
                        <div key={item.id} className="flex items-center justify-between py-1.5 text-sm">
                          <span className="text-ink">{item.description}</span>
                          <span className="flex items-center gap-1">
                            {steps.map(({ step, key, isFirst }) => (
                              <Fragment key={key}>
                                {!isFirst && <span className="text-2xs text-ink-muted">then</span>}
                                <Kbd>{step}</Kbd>
                              </Fragment>
                            ))}
                            {item.other && (
                              <>
                                <span className="text-2xs text-ink-muted">or</span>
                                <Kbd>{item.other}</Kbd>
                              </>
                            )}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
