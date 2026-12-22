/**
 * A remind offset in minutes before the due time, in the words the reminder menu uses: "15 min
 * before", "1 hour before", "1 day before", and longer offsets as days and hours.
 */
export function formatReminderOffset(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total === 0) return "at the due time";

  const count = (value: number, unit: string) => `${value} ${value === 1 ? unit : `${unit}s`}`;
  if (total < 1440) {
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    if (hours === 0) return `${mins} min before`;
    if (mins === 0) return `${count(hours, "hour")} before`;
    return `${count(hours, "hour")}, ${mins} min before`;
  }

  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  if (hours === 0) return `${count(days, "day")} before`;
  return `${count(days, "day")}, ${count(hours, "hour")} before`;
}
