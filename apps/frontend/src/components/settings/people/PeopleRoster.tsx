import type { AdminUser, UserRole } from "@taskboard/client";
import { Link2, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "../../../lib/cn";
import {
  canManagePerson,
  filterPeople,
  type PeopleFilter,
  peopleCounts,
  personActions,
} from "../../../lib/peopleLogic";
import { Button, Input } from "../../../ui";
import type { PersonMenuHandlers } from "./PersonMenu";
import { PersonRow } from "./PersonRow";

const FILTERS: Array<{ value: PeopleFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "active", label: "Active" },
  { value: "off", label: "Turned off" },
];

export function PeopleRoster({
  users,
  actorRole,
  actorId,
  keyCounts,
  handlers,
  highlightedId,
  onCreateLink,
  onAdd,
}: {
  users: AdminUser[];
  actorRole: UserRole | null;
  actorId: string | null;
  keyCounts: Map<string, number>;
  handlers: PersonMenuHandlers;
  highlightedId: string | null;
  onCreateLink: () => void;
  onAdd: () => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const counts = useMemo(() => peopleCounts(users), [users]);
  const visible = useMemo(() => filterPeople(users, { search, filter }), [users, search, filter]);
  const showToolbar = users.length >= 10;
  const onlySelf = users.length === 1 && users[0]?.id === actorId;
  const onlyFilter = !search && filter !== "all";

  useEffect(() => {
    if (showToolbar) return;
    setSearch("");
    setFilter("all");
  }, [showToolbar]);

  return (
    <section className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface">
      {showToolbar && (
        <div className="flex flex-col gap-2 border-b border-border p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted pointer-coarse:left-3 pointer-coarse:h-[var(--tb-icon-sm)] pointer-coarse:w-[var(--tb-icon-sm)]"
              aria-hidden="true"
            />
            <Input
              type="text"
              aria-label="Search people"
              placeholder="Search name or email…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-7! pr-8! pointer-coarse:pl-9! pointer-coarse:pr-12!"
            />
            {search && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearch("")}
                className="absolute right-0.5 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[var(--radius-sm)] text-ink-muted hover:bg-surface-hover hover:text-ink cursor-pointer pointer-coarse:right-0 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)]"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </div>
          <fieldset
            aria-label="Filter status"
            className="m-0 grid h-7 w-full min-w-0 grid-cols-3 rounded-[var(--radius-md)] border border-border-strong/80 bg-surface p-px pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:border-0 pointer-coarse:ring-1 pointer-coarse:ring-inset pointer-coarse:ring-border-strong/80 sm:inline-flex sm:w-auto"
          >
            <legend className="sr-only">Filter status</legend>
            {FILTERS.map((item) => {
              const active = filter === item.value;
              const count =
                item.value === "all" ? counts.total : item.value === "active" ? counts.active : counts.off;
              return (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(item.value)}
                  className={cn(
                    "flex h-6 min-w-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-[var(--radius-sm)] px-2 text-xs transition-colors duration-100 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:rounded-[var(--radius-md)] pointer-coarse:px-1 pointer-coarse:text-[length:var(--tb-text-secondary)] cursor-pointer",
                    active ? "bg-surface-active font-medium text-ink" : "text-ink-secondary hover:text-ink",
                  )}
                >
                  <span>{item.label}</span>
                  <span className="tabular-nums">({count})</span>
                </button>
              );
            })}
          </fieldset>
        </div>
      )}

      <div className="hidden h-7 items-center gap-3 border-b border-border px-4 text-2xs font-medium uppercase tracking-wider text-ink-muted sm:flex">
        <span className="min-w-0 flex-1">Person</span>
        <span className="w-20 shrink-0">Role</span>
        <span className="w-24 shrink-0 text-right">Last active</span>
        <span className="w-7 shrink-0 pointer-coarse:w-11" />
      </div>

      {visible.length === 0 ? (
        <div className="px-4 py-6 text-center">
          <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
            {search ? `No people match “${search}”.` : "No people to show."}
          </p>
          <Button
            size="sm"
            variant="ghost"
            className="mt-2"
            onClick={() => {
              setSearch("");
              setFilter("all");
            }}
          >
            {onlyFilter ? "Show all" : "Clear search"}
          </Button>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {visible.map((user) => {
            const actions = personActions(actorRole, actorId, user);
            return (
              <PersonRow
                key={user.id}
                user={user}
                isSelf={user.id === actorId}
                actions={actions && canManagePerson(actorRole, actorId, user) ? actions : null}
                keyCount={keyCounts.get(user.id) ?? 0}
                handlers={handlers}
                highlighted={highlightedId === user.id}
              />
            );
          })}
        </ul>
      )}

      {onlySelf && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-surface-subtle/45 p-4">
          <p className="text-sm text-ink-secondary pointer-coarse:text-[length:var(--tb-text-body)]">
            You’re the only person here. Add someone or create an invite link.
          </p>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={onCreateLink}>
              <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Create link</span>
            </Button>
            <Button size="sm" variant="secondary" onClick={onAdd}>
              Add person
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
