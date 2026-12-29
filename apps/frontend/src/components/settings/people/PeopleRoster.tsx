import { type ReactNode, useEffect, useMemo, useState } from "react";
import { cn } from "../../../lib/cn";
import { filterPeople, type PeopleFilter, type PersonLike, peopleCounts } from "../../../lib/peopleLogic";
import { ListToolbar, NoMatches, TOOLBAR_FROM } from "../ListToolbar";
import { PersonRow } from "./PersonRow";

/** A moment in a person's row: short, exact for the tooltip, and as said in the stacked row of a phone. */
export type RowTime = { short: string; exact?: string; phone: string };

/** The people of a workspace, or the accounts of the server, as a list with search for long ones. */
export function PeopleRoster<T extends PersonLike>({
  people,
  nouns,
  columns,
  meId,
  timeOf,
  openTasksOf,
  menuOf,
  highlightedId,
  initialSearch = "",
  onSearchCleared,
  footer,
}: {
  people: T[];
  /** What the list is of, in its search. */
  nouns: string;
  columns: { person: string; role: string; time: string; wideRole?: boolean };
  meId: string | null;
  timeOf: (person: T) => RowTime;
  /** Open tasks of a turned-off person, and how to look at them. */
  openTasksOf?: (person: T) => { count: number; onOpen: (() => void) | null } | null;
  menuOf: (person: T, className?: string) => ReactNode;
  highlightedId: string | null;
  initialSearch?: string;
  onSearchCleared?: () => void;
  footer?: ReactNode;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [filter, setFilter] = useState<PeopleFilter>("all");
  const counts = useMemo(() => peopleCounts(people), [people]);
  // A search that came with the address counts for a short list too, where it can be cleared.
  const showToolbar = people.length >= TOOLBAR_FROM || initialSearch !== "";
  const visible = useMemo(
    () => (showToolbar ? filterPeople(people, { search, filter }) : people),
    [people, showToolbar, search, filter],
  );

  useEffect(() => setSearch(initialSearch), [initialSearch]);

  const changeSearch = (next: string) => {
    setSearch(next);
    if (!next) onSearchCleared?.();
  };
  const reset = () => {
    changeSearch("");
    setFilter("all");
  };

  return (
    <section className="overflow-hidden rounded-[var(--radius-lg)] border border-border bg-surface">
      {showToolbar && (
        <ListToolbar
          search={search}
          onSearch={changeSearch}
          searchLabel={`Search ${nouns}`}
          placeholder="Search name or email…"
          filter={filter}
          onFilter={setFilter}
          filters={[
            { value: "all", label: "All", count: counts.total },
            { value: "active", label: "Active", count: counts.active },
            { value: "off", label: "Turned off", count: counts.off },
          ]}
        />
      )}
      <div className="hidden h-7 items-center gap-3 border-b border-border px-4 text-2xs font-medium uppercase tracking-wider text-ink-muted sm:flex">
        <span className="min-w-0 flex-1">{columns.person}</span>
        <span className={cn("shrink-0", columns.wideRole ? "w-24" : "w-20")}>{columns.role}</span>
        <span className="w-24 shrink-0 text-right">{columns.time}</span>
        <span className="w-7 shrink-0 pointer-coarse:w-11" />
      </div>
      {visible.length === 0 ? (
        <NoMatches
          text={search ? `No ${nouns} match “${search}”.` : `No ${nouns} to show.`}
          isFiltered={!search && filter !== "all"}
          onReset={reset}
        />
      ) : (
        <ul className="divide-y divide-border">
          {visible.map((person) => (
            <PersonRow
              key={person.id}
              person={person}
              isSelf={person.id === meId}
              wideRole={columns.wideRole ?? false}
              time={timeOf(person)}
              openTasks={openTasksOf?.(person) ?? null}
              menuOf={(className) => menuOf(person, className)}
              highlighted={highlightedId === person.id}
            />
          ))}
        </ul>
      )}
      {footer}
    </section>
  );
}
