// Wall-clock times in a named time zone, without a date library: what people type and read ("2026-10-21T19:00",
// "Tue 21 Oct 2026, 7:00 pm - 7:30 pm") against the instants systems store. Daylight saving is the zone's own.

const STAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parts(ms: number, timeZone: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second) };
}
/** The zone's offset from UTC at an instant, in milliseconds. */
function offsetAt(ms: number, timeZone: string): number {
  const p = parts(ms, timeZone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}
const pad = (n: number) => String(n).padStart(2, '0');

/** An instant as local wall-clock `yyyy-MM-ddTHH:mm` in the zone (null stays null). */
export function toLocalStamp(ms: number | null | undefined, timeZone: string): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return null;
  const p = parts(ms, timeZone);
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

/** Local wall-clock `yyyy-MM-ddTHH:mm` (seconds or a space allowed) in the zone → the instant. Throws on bad input.
 *  A time that doesn't exist (the hour skipped when clocks go forward) moves forward by the gap. */
export function fromLocalStamp(stamp: string, timeZone: string): number {
  const m = STAMP.exec(String(stamp).trim());
  if (!m) throw new RangeError(`Time '${stamp}' is not in the form yyyy-MM-ddTHH:mm (local time).`);
  const [y, mo, d, h, mi, s] = m.slice(1).map(x => Number(x ?? 0)) as [number, number, number, number, number, number];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) throw new RangeError(`Time '${stamp}' is not a real date and time.`);
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = guess - offsetAt(guess, timeZone);
  const second = guess - offsetAt(first, timeZone);
  return second;
}

/** `Tue 21 Oct 2026, 7:00 pm`, or a window `Tue 21 Oct 2026, 7:00 pm - 7:30 pm` (the end's date only when it differs). */
export function formatLocalWindow(start: string, end?: string | null): string {
  const one = (stamp: string, withDate: boolean) => {
    const m = STAMP.exec(stamp.trim());
    if (!m) return stamp;
    const [y, mo, d, h, mi] = m.slice(1, 6).map(Number) as [number, number, number, number, number];
    const time = `${h % 12 === 0 ? 12 : h % 12}:${pad(mi)} ${h < 12 ? 'am' : 'pm'}`;
    return withDate ? `${DAYS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]} ${d} ${MONTHS[mo - 1]} ${y}, ${time}` : time;
  };
  if (!end) return one(start, true);
  return `${one(start, true)} - ${one(end, start.slice(0, 10) !== end.slice(0, 10))}`;
}
