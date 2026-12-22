/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago". */
const MINUTE_MS = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

export function relativeTime(isoDate: string, now: number = Date.now()): string {
  const minutes = Math.round((now - new Date(isoDate).getTime()) / MINUTE_MS);
  if (minutes < 1) return "just now";
  if (minutes < MINUTES_PER_HOUR) return `${minutes} min ago`;
  const hours = Math.round(minutes / MINUTES_PER_HOUR);
  if (hours < HOURS_PER_DAY) return `${hours} h ago`;
  const days = Math.round(hours / HOURS_PER_DAY);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
