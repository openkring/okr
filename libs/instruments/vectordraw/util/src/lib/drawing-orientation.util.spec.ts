import { describe, expect, it } from 'vitest';

import { drawingOrientation, fitContentToPage, orientDrawingPage } from './drawing-orientation.util';

const LANDSCAPE = { width: 1600, height: 900 };
const PORTRAIT = { width: 900, height: 1600 };

describe('drawingOrientation', () => {
  it('follows from the page size', () => {
    expect(drawingOrientation(LANDSCAPE)).toBe('landscape');
    expect(drawingOrientation(PORTRAIT)).toBe('portrait');
    expect(drawingOrientation({ width: 500, height: 500 })).toBeUndefined();
  });
});

describe('orientDrawingPage', () => {
  it('swaps the sides only when needed', () => {
    expect(orientDrawingPage(LANDSCAPE, 'portrait')).toEqual(PORTRAIT);
    expect(orientDrawingPage(PORTRAIT, 'landscape')).toEqual(LANDSCAPE);
    expect(orientDrawingPage(LANDSCAPE, 'landscape')).toEqual(LANDSCAPE);
  });
});

describe('fitContentToPage', () => {
  it('leaves an empty drawing and content that is still on the page alone', () => {
    const unchanged = { scale: 1, dx: 0, dy: 0 };
    expect(fitContentToPage(undefined, LANDSCAPE, PORTRAIT)).toEqual(unchanged);
    expect(fitContentToPage({ left: 100, top: 100, width: 300, height: 300 }, LANDSCAPE, PORTRAIT)).toEqual(unchanged);
  });

  it('moves content that fits just far enough', () => {
    expect(fitContentToPage({ left: 1200, top: 100, width: 300, height: 300 }, LANDSCAPE, PORTRAIT)).toEqual({ scale: 1, dx: -600, dy: 0 });
    expect(fitContentToPage({ left: 0, top: 1000, width: 300, height: 300 }, PORTRAIT, LANDSCAPE)).toEqual({ scale: 1, dx: 0, dy: -400 });
  });

  it('scales content that is too large down and centres it', () => {
    const { scale, dx, dy } = fitContentToPage({ left: 0, top: 0, width: 1600, height: 900 }, LANDSCAPE, PORTRAIT);
    expect(scale).toBeCloseTo(864 / 1600);
    expect(dx).toBeCloseTo(18);
    expect(dy + (900 * scale) / 2).toBeCloseTo(800);
  });

  it('ignores what lay outside the old page', () => {
    expect(fitContentToPage({ left: -500, top: 0, width: 900, height: 100 }, LANDSCAPE, PORTRAIT)).toEqual({ scale: 1, dx: 0, dy: 0 });
    expect(fitContentToPage({ left: 2000, top: 0, width: 100, height: 100 }, LANDSCAPE, PORTRAIT)).toEqual({ scale: 1, dx: 0, dy: 0 });
  });
});
