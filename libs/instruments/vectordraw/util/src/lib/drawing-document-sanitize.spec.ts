import { describe, expect, it } from 'vitest';

import { createEmptyDrawingDocument, DrawingDocument } from './drawing-document';
import { isAllowedImageUrl, sanitizeDrawingDocument, stripXmlInvalidChars } from './drawing-document-sanitize';

const ORIGIN = 'https://img.example.com';
const withObjects = (objects: unknown[], extra: Partial<DrawingDocument> = {}): DrawingDocument => ({
  ...createEmptyDrawingDocument(),
  fabric: { version: '7.4.0', objects },
  ...extra,
});
const rect = { type: 'Rect', version: '7.4.0', originX: 'left', originY: 'top', left: 10, top: 20, width: 30, height: 40, fill: '#ff0000', stroke: 'rgb(0, 0, 0)', strokeWidth: 2, strokeDashArray: null, strokeLineCap: 'butt', strokeLineJoin: 'miter', opacity: 1, rx: 0, ry: 0 };

describe('sanitizeDrawingDocument', () => {
  it('keeps a clean document unchanged', () => {
    const doc = withObjects([
      rect,
      { type: 'Path', left: 0, top: 0, path: [['M', 0, 0], ['Q', 1, 2, 3, 4], ['L', 5, 6]], stroke: '#000', fill: null },
      { type: 'Polygon', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 5 }], fill: 'transparent' },
      { type: 'Textbox', text: 'Hallo <b>', fontFamily: 'Times New Roman', fontWeight: 'bold', fontSize: 32, fontStyle: 'normal', styles: [] },
      { type: 'Image', src: `${ORIGIN}/a.png`, crossOrigin: 'anonymous', width: 10, height: 10 },
      { type: 'Group', objects: [rect], layoutManager: { type: 'layoutManager', strategy: 'fit-content' } },
    ]);
    const { doc: clean, dropped } = sanitizeDrawingDocument(doc, [ORIGIN]);
    expect(dropped).toEqual([]);
    expect(clean).toEqual(doc);
  });

  it('drops unknown object types, also inside groups and clip paths', () => {
    const { doc, dropped } = sanitizeDrawingDocument(
      withObjects([{ type: 'Evil', html: '<script>' }, { type: 'Group', objects: [rect, { type: 'Iframe' }] }, { ...rect, clipPath: { type: 'Script' } }]),
    );
    expect(doc.fabric.objects).toHaveLength(2);
    expect((doc.fabric.objects[0] as { objects: unknown[] }).objects).toHaveLength(1);
    expect(doc.fabric.objects[1]).not.toHaveProperty('clipPath');
    expect(dropped).toEqual(expect.arrayContaining(['type:Evil', 'type:Iframe', 'type:Script', 'clipPath']));
  });

  it('drops unknown properties and __proto__ keys', () => {
    const hostile = JSON.parse('{"type":"Rect","left":1,"onclick":"x","__proto__":{"polluted":true}}') as unknown;
    const { doc, dropped } = sanitizeDrawingDocument(withObjects([hostile]));
    const o = doc.fabric.objects[0] as Record<string, unknown>;
    expect(o).toEqual({ type: 'Rect', left: 1 });
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(dropped).toContain('onclick');
  });

  it('keeps a plain id and drops a hostile one', () => {
    const { doc, dropped } = sanitizeDrawingDocument(withObjects([{ ...rect, id: 'shape_1' }, { ...rect, id: 'x"/><script>alert(1)</script>' }]));
    expect(doc.fabric.objects[0]).toHaveProperty('id', 'shape_1');
    expect(doc.fabric.objects[1]).not.toHaveProperty('id');
    expect(dropped).toContain('id');
  });

  it('requires numbers, enums and strict colours', () => {
    const { doc, dropped } = sanitizeDrawingDocument(
      withObjects([{ ...rect, left: '10', strokeLineCap: 'evil', strokeLineJoin: 'x', fillRule: 'y', fill: 'red;background:url(x)', stroke: 'url(#a)', opacity: Number.NaN }]),
    );
    const o = doc.fabric.objects[0] as Record<string, unknown>;
    for (const k of ['left', 'strokeLineCap', 'strokeLineJoin', 'fillRule', 'fill', 'stroke']) expect(o).not.toHaveProperty(k);
    expect(dropped).toEqual(expect.arrayContaining(['left', 'strokeLineCap', 'strokeLineJoin', 'fillRule', 'fill', 'stroke']));
  });

  it('rejects markup characters in font properties', () => {
    const { doc, dropped } = sanitizeDrawingDocument(
      withObjects([{ type: 'Textbox', text: 'a', fontFamily: 'x"/><script>', fontWeight: '<b>', fontStyle: 'italic"' }]),
    );
    expect(doc.fabric.objects[0]).toEqual({ type: 'Textbox', text: 'a' });
    expect(dropped).toEqual(expect.arrayContaining(['fontFamily', 'fontWeight', 'fontStyle']));
  });

  it('accepts image sources only as raster data URLs or on an allowed origin', () => {
    const { doc, dropped } = sanitizeDrawingDocument(
      withObjects([
        { type: 'Image', src: 'data:image/png;base64,AAAA' },
        { type: 'Image', src: 'https://evil.example/a.png' },
        { type: 'Image', src: 'javascript:alert(1)' },
        { type: 'Image', src: 'data:image/svg+xml;base64,AAAA' },
        { type: 'Group', objects: [{ type: 'Image', src: `${ORIGIN}/ok.png` }, { type: 'Image', src: 'http://evil.example/b.png' }] },
      ]),
      [ORIGIN],
    );
    expect(doc.fabric.objects).toHaveLength(2);
    expect((doc.fabric.objects[1] as { objects: unknown[] }).objects).toHaveLength(1);
    expect(dropped).toContain('src');
  });

  it('checks pattern sources and gradients', () => {
    const { doc, dropped } = sanitizeDrawingDocument(
      withObjects([
        { ...rect, fill: { type: 'pattern', source: 'https://evil.example/p.png', repeat: 'repeat' } },
        { ...rect, fill: { type: 'linear', coords: { x1: 0, y1: 0, x2: 1, y2: 0 }, colorStops: [{ offset: 0, color: '#fff' }, { offset: 1, color: 'blue' }] } },
        { ...rect, fill: { type: 'linear', coords: { x1: 0 }, colorStops: [{ offset: 0, color: '</style>' }] } },
      ]),
      [ORIGIN],
    );
    const [a, b, c] = doc.fabric.objects as Record<string, unknown>[];
    expect(a).not.toHaveProperty('fill');
    expect(b['fill']).toMatchObject({ type: 'linear' });
    expect(c['fill']).toMatchObject({ type: 'linear' });
    expect((c['fill'] as Record<string, unknown>)['colorStops']).toBeUndefined();
    expect(dropped).toContain('fill');
  });

  it('repairs document-level fields', () => {
    const { doc, dropped } = sanitizeDrawingDocument(withObjects([], { background: 'red"/><script>', width: -1, height: Number.POSITIVE_INFINITY }));
    expect(doc.background).toBe('#ffffff');
    expect(doc.width).toBe(1600);
    expect(doc.height).toBe(900);
    expect(dropped).toEqual(expect.arrayContaining(['background', 'width', 'height']));
  });

  it('stops at absurd nesting depth', () => {
    let deep: Record<string, unknown> = rect;
    for (let i = 0; i < 100; i++) deep = { type: 'Group', objects: [deep] };
    const { dropped } = sanitizeDrawingDocument(withObjects([deep]));
    expect(dropped).toContain('type:Group');
  });
});

describe('sanitizeDrawingDocument, fix round 2', () => {
  it('stores the canonical Fabric type for any casing', () => {
    const { doc, dropped } = sanitizeDrawingDocument(withObjects([{ type: 'RECT', left: 1 }, { type: 'itext', text: 'a' }, { type: 'TEXTBOX', text: 'b' }]));
    expect(doc.fabric.objects.map((o) => (o as { type: string }).type)).toEqual(['Rect', 'IText', 'Textbox']);
    expect(dropped).toEqual([]);
  });

  it('drops prototype-chain names used as types', () => {
    const { doc, dropped } = sanitizeDrawingDocument(withObjects([{ type: 'constructor' }, { type: '__proto__' }, { type: 'toString' }, { type: 'hasOwnProperty' }]));
    expect(doc.fabric.objects).toEqual([]);
    expect(dropped).toEqual(expect.arrayContaining(['type:constructor', 'type:__proto__', 'type:toString']));
  });

  it('strips XML-invalid characters from text and font names', () => {
    const { doc } = sanitizeDrawingDocument(
      withObjects([{ type: 'Textbox', text: 'a\u000Bb\u0000c\uFFFEd\uD800e\uDC00f😀\tg\nh', fontFamily: 'Ari\u0001al' }]),
    );
    expect(doc.fabric.objects[0]).toMatchObject({ text: 'abcdef😀\tg\nh', fontFamily: 'Arial' });
  });

  it('keeps a colour-checked textDecorationColor', () => {
    const { doc, dropped } = sanitizeDrawingDocument(
      withObjects([{ type: 'Textbox', text: 'a', textDecorationColor: '#ff0000' }, { type: 'Textbox', text: 'b', textDecorationColor: 'red"/><x' }]),
    );
    expect(doc.fabric.objects[0]).toHaveProperty('textDecorationColor', '#ff0000');
    expect(doc.fabric.objects[1]).not.toHaveProperty('textDecorationColor');
    expect(dropped).toContain('textDecorationColor');
  });
});

describe('stripXmlInvalidChars', () => {
  it('keeps tab, LF, CR and surrogate pairs; removes the rest', () => {
    expect(stripXmlInvalidChars('\t\n\r😀\u000B\u001F\uFFFF\uDBFF')).toBe('\t\n\r😀');
  });

  it('makes a Word-pasted text parseable as SVG', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><text>a${'\u000B'}b</text></svg>`;
    const parse = (x: string) => new DOMParser().parseFromString(x, 'image/svg+xml').getElementsByTagName('parsererror').length;
    expect(parse(svg)).toBeGreaterThan(0);
    expect(parse(stripXmlInvalidChars(svg))).toBe(0);
  });
});

describe('isAllowedImageUrl', () => {
  it('allows raster data URLs and listed origins only', () => {
    expect(isAllowedImageUrl('data:image/jpeg;base64,AAAA', [])).toBe(true);
    expect(isAllowedImageUrl(`${ORIGIN}/x.png`, [ORIGIN])).toBe(true);
    expect(isAllowedImageUrl(`${ORIGIN}/x.png`, [])).toBe(false);
    expect(isAllowedImageUrl('/relative.png', [ORIGIN])).toBe(false);
    expect(isAllowedImageUrl('data:text/html,x', [ORIGIN])).toBe(false);
  });
});
