import { Skeleton } from "../../ui";
import { StageIcon } from "../StageIcon";

export interface BoardLoadingProps {
  /** Stage names already known for this board; falls back to the server's starter names. */
  stageNames?: readonly string[];
  cardsPerColumn?: number;
}

const PLACEHOLDER_COLUMNS = [0, 1, 2];
const CARD_SHAPES = ["first", "second", "third"] as const;

/** Loading shape for a board: real column names when known, else plain bars, and three card shapes per column. */
export function BoardLoading({ stageNames, cardsPerColumn = 3 }: BoardLoadingProps) {
  const names = stageNames && stageNames.length > 0 ? stageNames : null;
  const columns = names
    ? names.map((name, index) => ({ key: name, name, index, count: names.length }))
    : PLACEHOLDER_COLUMNS.map((index) => ({
        key: `placeholder-${index}`,
        name: null,
        index,
        count: PLACEHOLDER_COLUMNS.length,
      }));
  return (
    <div role="status" aria-label="Loading board" aria-busy="true" className="flex gap-3 overflow-hidden">
      {columns.map(({ key, name, index, count }) => (
        <section
          key={key}
          className="flex w-[min(20rem,calc(100vw-3rem))] shrink-0 flex-col rounded-[var(--radius-lg)] border border-border bg-column"
        >
          <header className="flex h-10 shrink-0 items-center gap-1.5 pl-[22px] pr-1.5">
            {name ? (
              <>
                <StageIcon index={index} count={count} />
                <span className="truncate text-sm font-semibold text-ink">{name}</span>
              </>
            ) : (
              <Skeleton className="h-4 w-16 rounded-[2px]" />
            )}
          </header>
          <div className="space-y-2 px-2 pb-2 pt-0.5">
            {CARD_SHAPES.slice(0, cardsPerColumn).map((card) => (
              <div key={card} className="rounded-[var(--radius-lg)] border border-border bg-surface p-3">
                <Skeleton className="h-3 w-12 rounded-[2px]" />
                <div className="mt-2 space-y-1.5">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-3 w-3/5" />
                </div>
                <div className="mt-2.5 flex gap-1.5">
                  <Skeleton className="h-4 w-12 rounded-full" />
                  <Skeleton className="h-4 w-10 rounded-full" />
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
