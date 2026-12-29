import type { TaskAssigneeRef, UserListItem } from "@taskboard/client";
import { Check, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMe, useUsers } from "../api/hooks";
import { offLabel, offSuffix } from "../lib/assigning";
import { cn } from "../lib/cn";
import { Input, PopoverList } from "../ui";
import { Avatar, UnassignedIcon } from "./Avatar";

type PickerItem =
  | {
      kind: "user";
      user: { id: string; username: string; disabled?: boolean; removed?: boolean };
      hint?: string;
    }
  | { kind: "unassigned" };

const ROW =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 text-left text-sm text-ink outline-none hover:bg-surface-hover focus-visible:bg-surface-hover pointer-coarse:h-[var(--tb-row-h)] pointer-coarse:gap-2.5 pointer-coarse:px-3 pointer-coarse:text-[length:var(--tb-text-body)]";

function matches(needle: string, ...words: string[]): boolean {
  if (!needle) return true;
  return words.some((word) => word.toLowerCase().includes(needle));
}

/**
 * Shared assignee picker: current person first ("You"), then Unassigned, a turned-off person already
 * on the task, and everyone else enabled A–Z. Arrow keys move, Enter picks, Escape clears or closes.
 */
export function AssigneePicker({
  value,
  current,
  onPick,
  onClose,
}: {
  /** The task's current assignee id; undefined when there is no current value to tick (bulk assign). */
  value?: string | null;
  current?: TaskAssigneeRef | null;
  onPick: (user: { id: string; username: string } | null) => void;
  onClose?: () => void;
}) {
  const { data: users = [] } = useUsers();
  const { data: me } = useMe();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const baseId = useId().replace(/:/g, "");
  const listId = `assignee-picker-${baseId}`;
  const optionId = (index: number) => `${listId}-opt-${index}`;
  const hasValue = value !== undefined;

  const meUser = useMemo(() => {
    const id = me?.user?.id;
    if (!id) return null;
    const listed = users.find((user) => user.id === id);
    if (listed) return { id: listed.id, username: listed.username, disabled: false };
    return { id, username: me?.user?.username ?? "You", disabled: false };
  }, [me?.user?.id, me?.user?.username, users]);

  const currentUser = useMemo(() => {
    if (!hasValue || !value) return null;
    if (current?.id === value) return current;
    const listed = users.find((user) => user.id === value);
    return listed
      ? { id: listed.id, username: listed.username, disabled: listed.disabled, removed: "former" in listed }
      : null;
  }, [current, hasValue, users, value]);

  const allItems = useMemo<PickerItem[]>(() => {
    const items: PickerItem[] = [];
    const others = users
      .filter((user) => !user.disabled && user.id !== meUser?.id)
      .sort((a, b) => a.username.localeCompare(b.username));
    if (meUser) items.push({ kind: "user", user: meUser, hint: "You" });
    items.push({ kind: "unassigned" });
    if (currentUser?.disabled && currentUser.id !== meUser?.id) {
      items.push({
        kind: "user",
        user: { ...currentUser, disabled: true },
        hint: offLabel(currentUser) ?? undefined,
      });
    }
    for (const user of others) {
      items.push({ kind: "user", user: { id: user.id, username: user.username, disabled: false } });
    }
    return items;
  }, [currentUser, meUser, users]);

  const needle = query.trim().toLowerCase();
  const items = useMemo(
    () =>
      allItems.filter((item) => {
        if (item.kind === "unassigned") return matches(needle, "unassigned");
        if (needle && item.user.id === meUser?.id && matches(needle, "you", "me")) return true;
        return matches(needle, item.user.username);
      }),
    [allItems, meUser?.id, needle],
  );

  const activeIndex = items.length === 0 ? 0 : Math.min(active, items.length - 1);
  const activeOption = items[activeIndex] ? optionId(activeIndex) : undefined;

  useEffect(() => {
    if (!activeOption) return;
    listRef.current?.querySelector(`[id="${activeOption}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeOption]);

  const pick = (item: PickerItem | undefined) => {
    if (!item) return;
    if (item.kind === "unassigned") onPick(null);
    else onPick({ id: item.user.id, username: item.user.username });
    onClose?.();
  };

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((current) => Math.min(items.length - 1, current + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((current) => Math.max(0, current - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(items[activeIndex]);
    } else if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    } else if (event.key === "Tab") {
      event.preventDefault();
    }
  };

  const isActive = (item: PickerItem) => {
    const id = item.kind === "unassigned" ? null : item.user.id;
    return hasValue && value === id;
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
          aria-hidden="true"
        />
        <Input
          autoFocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={onInputKeyDown}
          placeholder="Assign to…"
          aria-label="Assign to"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={activeOption}
          aria-autocomplete="list"
          maxLength={100}
          className="h-7 pl-7! text-sm pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:pl-9! pointer-coarse:text-[length:var(--tb-text-input)]"
        />
      </div>
      <div ref={listRef} id={listId} role="listbox" aria-label="People">
        <PopoverList>
          {items.length === 0 && <p className="px-2 py-2 text-xs text-ink-muted">No matching people</p>}
          {items.map((item, index) => {
            const selected = isActive(item);
            const focused = index === activeIndex;
            if (item.kind === "unassigned") {
              return (
                <button
                  key="unassigned"
                  id={optionId(index)}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseMove={() => setActive(index)}
                  onClick={() => pick(item)}
                  className={cn(ROW, focused && "bg-surface-hover")}
                >
                  <UnassignedIcon size="md" />
                  <span className="min-w-0 flex-1 truncate">Unassigned</span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
                </button>
              );
            }
            const { user, hint } = item;
            return (
              <button
                key={user.id}
                id={optionId(index)}
                type="button"
                role="option"
                aria-selected={selected}
                tabIndex={-1}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setActive(index)}
                onClick={() => pick(item)}
                className={cn(ROW, focused && "bg-surface-hover", user.disabled && "text-ink-muted")}
              >
                <Avatar user={user} size="md" label={`${user.username}${offSuffix(user)}`} />
                <span className="min-w-0 flex-1 truncate" title={user.username}>
                  {user.username}
                </span>
                {hint && (
                  <span className="shrink-0 text-2xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                    {hint}
                  </span>
                )}
                {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />}
              </button>
            );
          })}
        </PopoverList>
      </div>
    </div>
  );
}

export type PickerUser = Pick<UserListItem, "id" | "username">;
