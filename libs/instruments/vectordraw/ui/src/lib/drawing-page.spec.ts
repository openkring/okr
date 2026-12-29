import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { contentBounds, moveContentToPage } from './drawing-page';

const LANDSCAPE = { width: 1600, height: 900 };
const PORTRAIT = { width: 900, height: 1600 };

describe('moveContentToPage', () => {
  beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });   // jsdom has no 2D context
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps rotated, grouped and centre-origin objects on the turned page', async () => {
    const f = await import('fabric');
    const style = { stroke: '#1f2937', strokeWidth: 16, strokeUniform: true, originX: 'left' as const, originY: 'top' as const };
    const objects = [
      new f.Rect({ ...style, left: 20, top: 20, width: 300, height: 200 }),
      new f.Rect({ ...style, left: 800, top: 300, width: 300, height: 100, angle: 30 }),
      new f.Path('M 1200 700 L 1550 850', { stroke: '#1f2937', strokeWidth: 4, fill: null }),
      new f.Group([new f.Rect({ left: 1300, top: 100, width: 100, height: 100 }), new f.Rect({ left: 1450, top: 200, width: 100, height: 100 })]),
    ];
    moveContentToPage(objects, LANDSCAPE, PORTRAIT);

    const b = contentBounds(objects);
    expect(b).toBeDefined();
    if (!b) return;
    expect(b.left).toBeGreaterThanOrEqual(0);
    expect(b.top).toBeGreaterThanOrEqual(0);
    expect(b.left + b.width).toBeLessThanOrEqual(PORTRAIT.width);
    expect(b.top + b.height).toBeLessThanOrEqual(PORTRAIT.height);
    expect(objects[1].angle).toBe(30);   // the content stays upright
  });

  it('only moves content that fits', async () => {
    const f = await import('fabric');
    const rect = new f.Rect({ left: 1200, top: 100, width: 300, height: 300, strokeWidth: 0, originX: 'left', originY: 'top' });
    moveContentToPage([rect], LANDSCAPE, PORTRAIT);
    expect([rect.left, rect.top, rect.scaleX, rect.scaleY]).toEqual([600, 100, 1, 1]);
  });

  it('has nothing to do for an empty drawing', () => {
    expect(contentBounds([])).toBeUndefined();
    expect(() => moveContentToPage([], LANDSCAPE, PORTRAIT)).not.toThrow();
  });
});
