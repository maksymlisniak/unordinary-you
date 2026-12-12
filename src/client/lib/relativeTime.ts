import { useEffect, useState } from "react";

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const startOfDay = (time: number) => new Date(time).setHours(0, 0, 0, 0);

/** "now", "7 minutes ago", "2 hours ago", "yesterday", then a short date ("Dec 3", with the year when it differs). */
export function relativeTime(time: number, now = Date.now()) {
  const elapsed = Math.max(0, now - time);
  if (elapsed < MINUTE) return relative.format(0, "second");
  if (elapsed < HOUR) return relative.format(-Math.floor(elapsed / MINUTE), "minute");
  const days = Math.round((startOfDay(now) - startOfDay(time)) / DAY);
  if (elapsed < DAY && days === 0) return relative.format(-Math.floor(elapsed / HOUR), "hour");
  if (days <= 1) return relative.format(-1, "day");
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }).format(time);
}

/** The current time, refreshed every minute while `enabled`, so relative labels stay current. */
export function useNow(enabled = true, interval = MINUTE) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [enabled, interval]);
  return now;
}

export const fullDate = (time: number) => new Intl.DateTimeFormat("en", { dateStyle: "full", timeStyle: "short" }).format(time);
