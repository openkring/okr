import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sanitizeDrawingDocument, createEmptyDrawingDocument } from '@okr/instruments-vectordraw-util';

/**
 * Guards the allow-list of sanitizeDrawingDocument against the Fabric version actually installed:
 * everything this editor creates must survive the sanitiser unchanged, or every load would lose data.
 */
describe('fabric output vs sanitizeDrawingDocument', () => {
  // jsdom has no 2D context (no `canvas` package): answer null quietly instead of logging «Not implemented». The test
  // only serialises (toObject), which needs no context; rendering is switched off below.
  beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps every property Fabric serialises for the shapes the editor creates', async () => {
    const f = await import('fabric');
    const origin = 'https://img.example.com';
    const style = { stroke: '#1f2937', strokeWidth: 4, strokeDashArray: [12, 8], opacity: 0.5, strokeUniform: true, originX: 'left' as const, originY: 'top' as const };
    const img = document.createElement('img');
    img.src = `${origin}/a.png`;   // FabricImage serialises the element's src
    const objects = [
      new f.Rect({ ...style, left: 1, top: 2, width: 30, height: 40, fill: '#ff0000' }),
      new f.Ellipse({ ...style, left: 1, top: 2, rx: 10, ry: 5, fill: null }),
      new f.Line([0, 0, 10, 10], style),
      new f.Polyline([{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 1 }], { ...style, fill: null }),
      new f.Polygon([{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 1 }], style),
      new f.Path('M 0 0 Q 1 2 3 4 L 5 6', { ...style, fill: null }),
      new f.Group([new f.Rect({ width: 5, height: 5 }), new f.Circle({ radius: 3 })]),
      new f.FabricImage(img, { crossOrigin: 'anonymous' }),
    ];
    // no render on add: a scheduled render would hit the missing context after the test (uncaught clearRect on null)
    const canvas = new f.StaticCanvas(undefined, { width: 100, height: 100, renderOnAddRemove: false });
    canvas.add(...objects);
    const doc = { ...createEmptyDrawingDocument(), fabric: { version: f.version, objects: canvas.toObject().objects as unknown[] } };
    const { doc: clean, dropped } = sanitizeDrawingDocument(JSON.parse(JSON.stringify(doc)), [origin]);
    expect(doc.fabric.objects).toHaveLength(objects.length);   // serialised without a 2D context
    expect(dropped).toEqual([]);
    expect(clean.fabric.objects).toEqual(JSON.parse(JSON.stringify(doc.fabric.objects)));
  });
});
