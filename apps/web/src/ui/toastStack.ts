import type { ToastInput } from "./Toast";

export type ToastMember = ToastInput & { id: string };
/** One toast. Similar ones in a row share it, with one action for all of them. */
export type ToastEntry = { key: string; members: ToastMember[]; exiting?: boolean };

const MAX_HELD = 3;

/** Toasts that wait below a newer one and come back after it: they were not read yet. */
const isHeld = ({ members }: ToastEntry) =>
  members.some((member) => member.duration === 0 || member.variant === "danger");

/** Adds a toast. Only the last entry is on screen, so a new one replaces it or joins it. */
export function addToast(stack: readonly ToastEntry[], toast: ToastMember): ToastEntry[] {
  const top = stack.at(-1);
  if (top && !top.exiting && toast.group && top.members[0]?.group?.key === toast.group.key) {
    const members = [...top.members.filter((member) => member.id !== toast.id), toast];
    return [...stack.slice(0, -1), { ...top, members }];
  }
  const held = stack.filter((entry) => !entry.exiting && isHeld(entry)).slice(-MAX_HELD);
  return [...held, { key: toast.id, members: [toast] }];
}

/** Takes one toast back, for example because what it announced failed. The last one closes the entry. */
export function dropToast(stack: readonly ToastEntry[], id: string): ToastEntry[] {
  const top = stack.at(-1);
  return stack.flatMap((entry) => {
    if (!entry.members.some((member) => member.id === id)) return [entry];
    const members = entry.members.filter((member) => member.id !== id);
    if (members.length > 0) return [{ ...entry, members }];
    return entry === top ? [{ ...entry, exiting: true }] : [];
  });
}

/** What an entry shows: its only toast, or the words and the joint action of the group. */
export function toastView({ members }: ToastEntry): ToastInput {
  const last = members.at(-1) as ToastMember;
  if (members.length === 1) return last;
  return {
    ...last,
    title: last.group?.title(members.length) ?? last.title,
    description: undefined,
    secondaryAction: undefined,
    action: last.action && {
      label: last.action.label,
      // Newest first, so each undo finds the state it left behind.
      onClick: () => {
        for (const member of [...members].reverse()) member.action?.onClick();
      },
    },
  };
}
