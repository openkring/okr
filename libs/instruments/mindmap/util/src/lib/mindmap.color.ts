/** Line colours of the main branches, by position. Medium tones, readable on a light and on a dark background. */
const BRANCH_COLORS: readonly string[] = [
  '#e4572e', '#f0a202', '#4c9f38', '#1f9e9e', '#2f7ed8', '#7a5cd6', '#c94f9b', '#8a7356',
];

/** The line colour of a main branch; its subtopics inherit it. */
export function branchColor(index: number): string {
  return index < 0 ? '#808080' : BRANCH_COLORS[index % BRANCH_COLORS.length];
}

/** Only a hex colour may reach a style: `url(…)` would make every viewer load something from elsewhere. */
export function isHexColor(color: unknown): color is string {
  return typeof color === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color);
}

/** The fill a new colour starts with (a soft yellow, like a note on the whiteboard). */
export const DEFAULT_NODE_COLOR = '#ffe08a';

/** Black or white text on a `#rrggbb` fill, whichever has the higher contrast. Anything else counts as light. */
export function textColorOn(hex: string): '#000000' | '#ffffff' {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return '#000000';
  const channel = (start: number): number => {
    const c = parseInt(hex.slice(start, start + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  // contrast to white 1.05 / (l + 0.05) against contrast to black (l + 0.05) / 0.05
  return (luminance + 0.05) ** 2 > 1.05 * 0.05 ? '#000000' : '#ffffff';
}
