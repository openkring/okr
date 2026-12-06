/**
 * A theme colour for echarts, which draws on a canvas and cannot read CSS variables itself.
 * Read once when the option is built; the fallback serves SSR and tests.
 */
export function cssColor(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Cents → CHF for the chart axes (two decimals, no float noise). */
export function chf(cents: number | null): number | null {
  return cents === null ? null : Math.round(cents) / 100;
}
