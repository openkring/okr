import { describe, expect, it } from 'vitest';

import { beforeAfterClip, beforeAfterFromKey, beforeAfterFromPointer, clampBeforeAfter } from './before-after.util';

describe('clampBeforeAfter', () => {
  it('clamps to 0..100 and defaults to 50', () => {
    expect(clampBeforeAfter(-5)).toBe(0);
    expect(clampBeforeAfter(120)).toBe(100);
    expect(clampBeforeAfter(33)).toBe(33);
    expect(clampBeforeAfter(undefined)).toBe(50);
    expect(clampBeforeAfter(Number.NaN)).toBe(50);
  });
});

describe('beforeAfterFromPointer', () => {
  const rect = { left: 100, top: 50, width: 200, height: 400 };
  it('measures along the x axis when horizontal', () => {
    expect(beforeAfterFromPointer(rect, 150, 999, 'horizontal')).toBe(25);
    expect(beforeAfterFromPointer(rect, 0, 0, 'horizontal')).toBe(0);
    expect(beforeAfterFromPointer(rect, 900, 0, 'horizontal')).toBe(100);
  });
  it('measures along the y axis when vertical', () => {
    expect(beforeAfterFromPointer(rect, 0, 350, 'vertical')).toBe(75);
  });
  it('returns the middle for an empty box', () => {
    expect(beforeAfterFromPointer({ ...rect, width: 0 }, 150, 0, 'horizontal')).toBe(50);
  });
});

describe('beforeAfterFromKey', () => {
  it('steps by 1, or 10 with shift', () => {
    expect(beforeAfterFromKey(50, 'ArrowRight')).toBe(51);
    expect(beforeAfterFromKey(50, 'ArrowUp')).toBe(49);
    expect(beforeAfterFromKey(50, 'ArrowDown', true)).toBe(60);
    expect(beforeAfterFromKey(50, 'PageUp')).toBe(40);
  });
  it('jumps to the ends and clamps', () => {
    expect(beforeAfterFromKey(50, 'Home')).toBe(0);
    expect(beforeAfterFromKey(50, 'End')).toBe(100);
    expect(beforeAfterFromKey(99.5, 'ArrowRight')).toBe(100);
  });
  it('ignores other keys', () => {
    expect(beforeAfterFromKey(50, 'a')).toBeUndefined();
  });
});

describe('beforeAfterClip', () => {
  it('clips from the left when horizontal and from the top when vertical', () => {
    expect(beforeAfterClip(30, 'horizontal')).toBe('inset(0 0 0 30%)');
    expect(beforeAfterClip(30, 'vertical')).toBe('inset(30% 0 0 0)');
  });
});
