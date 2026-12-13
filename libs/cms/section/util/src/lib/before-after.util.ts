import { SHORT_NAME_LENGTH } from '@okr/shared-constants';
import type { BeforeAfterOrientation } from '@okr/shared-models';

/** The captions on the two pictures of a before/after block. */
export const BEFORE_AFTER_LABEL_LENGTH = SHORT_NAME_LENGTH;

/** Keyboard step of the divider in percent; Shift (or PageUp/PageDown) moves ten times as far. */
export const BEFORE_AFTER_STEP = 1;
export const BEFORE_AFTER_BIG_STEP = 10;

/** Clamps a divider position to 0..100; anything not a finite number becomes 50. */
export function clampBeforeAfter(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 50;
  return Math.min(100, Math.max(0, value));
}

/** The divider position (percent) under a pointer at client coordinates x/y inside the box `rect`. */
export function beforeAfterFromPointer(
  rect: { left: number; top: number; width: number; height: number },
  x: number, y: number, orientation: BeforeAfterOrientation,
): number {
  const size = orientation === 'vertical' ? rect.height : rect.width;
  if (size <= 0) return 50;
  const offset = orientation === 'vertical' ? y - rect.top : x - rect.left;
  return clampBeforeAfter((offset / size) * 100);
}

/**
 * The new divider position after a key press, or undefined for a key the slider does not handle.
 * Arrow keys of both axes work in both orientations, like a native slider.
 */
export function beforeAfterFromKey(position: number, key: string, shift = false): number | undefined {
  const step = shift ? BEFORE_AFTER_BIG_STEP : BEFORE_AFTER_STEP;
  switch (key) {
    case 'ArrowLeft': case 'ArrowUp': return clampBeforeAfter(position - step);
    case 'ArrowRight': case 'ArrowDown': return clampBeforeAfter(position + step);
    case 'PageUp': return clampBeforeAfter(position - BEFORE_AFTER_BIG_STEP);
    case 'PageDown': return clampBeforeAfter(position + BEFORE_AFTER_BIG_STEP);
    case 'Home': return 0;
    case 'End': return 100;
    default: return undefined;
  }
}

/**
 * The CSS clip-path of the after picture: it shows from the divider to the right edge (horizontal)
 * or to the bottom edge (vertical), so the before picture stays visible left of / above the divider.
 */
export function beforeAfterClip(position: number, orientation: BeforeAfterOrientation): string {
  const p = clampBeforeAfter(position);
  return orientation === 'vertical' ? `inset(${p}% 0 0 0)` : `inset(0 0 0 ${p}%)`;
}
