// Weekly schedules are stored as local wall-clock time + IANA time zone, so "23:30 on weekdays"
// stays 23:30 across daylight-saving changes.

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length > 64) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

function parts(date: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(date).map((x) => [x.type, Number(x.value)]));
  return p as Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;
}

/** Milliseconds the zone is ahead of UTC at that instant. */
function offset(date: Date, tz: string): number {
  const p = parts(date, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(date.getTime() / 1000) * 1000;
}

/** Next instant strictly after `from` that falls on one of `days` (0=Sunday) at `time` ("HH:MM") in `tz`. */
export function nextWeeklyRun(time: string, days: number[], tz: string, from: Date): Date | null {
  const m = /^(\d{2}):(\d{2})/.exec(time);
  if (!m || !days.length) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  const today = parts(from, tz);
  for (let k = 0; k <= 7; k++) {
    const local = Date.UTC(today.year, today.month - 1, today.day + k, h, min);
    if (!days.includes(new Date(local).getUTCDay())) continue;
    let at = local - offset(new Date(local), tz);
    at = local - offset(new Date(at), tz); // second pass: correct offset on DST-change days
    if (at > from.getTime()) return new Date(at);
  }
  return null;
}
