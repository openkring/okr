const pad = (n: number, width = 2): string => String(Math.floor(n)).padStart(width, '0');

/** Stopwatch reading: `mm:ss.hh`, from one hour on `h:mm:ss.hh`. Negative input counts as 0. */
export function formatStopwatch(ms: number): string {
  const t = Math.max(0, Math.floor(ms));
  const hundredths = Math.floor(t / 10) % 100;
  const seconds = Math.floor(t / 1000) % 60;
  const minutes = Math.floor(t / 60_000) % 60;
  const hours = Math.floor(t / 3_600_000);
  const base = `${pad(minutes)}:${pad(seconds)}.${pad(hundredths)}`;
  return hours > 0 ? `${hours}:${base}` : base;
}

/** Timer reading: `mm:ss`, from one hour on `h:mm:ss`. Rounds UP to the full second, so 0:00 means done. */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Offset between two zones, for the Weltuhr's note line: `+5 h`, `−3 h`, `+4:30 h`, `±0 h`.
 * Uses the typographic minus, as the iOS app and print do.
 */
export function formatOffset(minutes: number): string {
  if (minutes === 0) return '±0 h';
  const sign = minutes > 0 ? '+' : '−';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m ? `${sign}${h}:${pad(m)} h` : `${sign}${h} h`;
}

/** A UTC offset as a band label: `UTC`, `UTC+5`, `UTC−3`, `UTC+5:30`. */
export function formatUtcOffset(minutes: number): string {
  if (minutes === 0) return 'UTC';
  const sign = minutes > 0 ? '+' : '−';
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m ? `UTC${sign}${h}:${pad(m)}` : `UTC${sign}${h}`;
}

/** Splits a duration into whole hours, minutes and seconds (for the timer's picker columns). */
export function splitDuration(ms: number): { hours: number; minutes: number; seconds: number } {
  const total = Math.max(0, Math.round(ms / 1000));
  return { hours: Math.floor(total / 3600), minutes: Math.floor(total / 60) % 60, seconds: total % 60 };
}

export function joinDuration(hours: number, minutes: number, seconds: number): number {
  const v = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  return ((v(hours) * 60 + v(minutes)) * 60 + v(seconds)) * 1000;
}
