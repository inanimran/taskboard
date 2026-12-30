const PRIORITY_RANK = { high: 0, normal: 1, low: 2, none: 3 };

type CalendarEntry = {
  day?: string;
  at?: string | null;
  priority: keyof typeof PRIORITY_RANK;
  title: string | null;
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Without case and accents, and the same in every browser: `localeCompare` depends on where it runs. */
const plainTitle = (title: string | null) =>
  (title ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The order of the calendar: by day, and in a day first the tasks with a time, as they come, then by
 * priority and title. The server sorts with it, and so does the web app when it places a task itself.
 */
export function compareCalendarTasks(a: CalendarEntry, b: CalendarEntry): number {
  return (
    compare(a.day ?? "", b.day ?? "") ||
    Number(!a.at) - Number(!b.at) ||
    compare(a.at ?? "", b.at ?? "") ||
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
    compare(plainTitle(a.title), plainTitle(b.title)) ||
    compare(a.title ?? "", b.title ?? "")
  );
}
