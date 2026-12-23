import { describe, expect, it } from 'vitest';

import {
  bytesToBase64, DRAWING_INLINE_MAX_PICTURES, DRAWING_INLINE_SVG_MAX_LENGTH, drawingImagePath, drawingImagePathOf,
  DrawingInlineBudget, findDrawingImageRefs, replaceSvgHrefs,
} from './drawing-image-inline';

const IMGIX = 'https://bkaiser.imgix.net';
const SOURCES = { bases: [IMGIX], buckets: ['okr-bucket'] };
const PATH = 'tenant/scs/document/drawing-image-abc123.png';

describe('drawingImagePathOf', () => {
  it('matches this tenant\'s drawing pictures under a known imgix base or bucket', () => {
    expect(drawingImagePathOf(`${IMGIX}/${PATH}`, 'scs', SOURCES)).toEqual({ path: PATH, mimeType: 'image/png' });
    expect(drawingImagePathOf(`https://firebasestorage.googleapis.com/v0/b/okr-bucket/o/${encodeURIComponent(PATH)}?alt=media&amp;token=t`, 'scs', SOURCES))
      .toEqual({ path: PATH, mimeType: 'image/png' });
    expect(drawingImagePathOf(`https://storage.googleapis.com/okr-bucket/${PATH}?X-Goog-Signature=s`, 'scs', SOURCES))
      .toEqual({ path: PATH, mimeType: 'image/png' });
    expect(drawingImagePathOf(`${IMGIX}/tenant/scs/document/drawing-image-x.jpg`, 'scs', SOURCES)?.mimeType).toBe('image/jpeg');
  });

  it('leaves another tenant, another folder, the private source and foreign hosts alone', () => {
    expect(drawingImagePathOf(`${IMGIX}/tenant/other/document/drawing-image-abc123.png`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`${IMGIX}/tenant/scs/document/photo.png`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`${IMGIX}/tenant/scs/private/drawing-image-abc123.png`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`https://bkaiser-private.imgix.net/${PATH}`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`https://evil.example/${PATH}`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`${IMGIX}/${PATH}?w=100`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`${IMGIX}/${PATH}/../../x.png`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`https://firebasestorage.googleapis.com/v0/b/other-bucket/o/${encodeURIComponent(PATH)}`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`http://storage.googleapis.com/okr-bucket/${PATH}`, 'scs', SOURCES)).toBeUndefined();
    expect(drawingImagePathOf(`${IMGIX}/${PATH}`, '', SOURCES)).toBeUndefined();
  });
});

describe('findDrawingImageRefs / replaceSvgHrefs', () => {
  const svg = `<svg><image href="${IMGIX}/${PATH}"/><image xlink:href='${IMGIX}/${PATH}'/>`
    + `<image href="${IMGIX}/tenant/other/document/drawing-image-z.png"/><a href="https://example.org"/>`
    + `<metadata>{"src":"${IMGIX}/${PATH}"}</metadata></svg>`;

  it('finds each picture once, in href and xlink:href', () => {
    expect(findDrawingImageRefs(svg, 'scs', SOURCES)).toEqual([{ url: `${IMGIX}/${PATH}`, path: PATH, mimeType: 'image/png', count: 2 }]);
  });

  it('replaces only href values, never the metadata text or other links', () => {
    const out = replaceSvgHrefs(svg, { [`${IMGIX}/${PATH}`]: 'data:image/png;base64,AA==' });
    expect(out).toContain(`<image href="data:image/png;base64,AA=="/>`);
    expect(out).toContain(`<image xlink:href='data:image/png;base64,AA=='/>`);
    expect(out).toContain(`{"src":"${IMGIX}/${PATH}"}`);
    expect(out).toContain('tenant/other/document/drawing-image-z.png');
    expect(out).toContain('href="https://example.org"');
  });
});

describe('drawingImagePath / bytesToBase64', () => {
  it('builds the picture path and encodes bytes', () => {
    expect(drawingImagePath('scs', 'h1', '.png')).toBe('tenant/scs/document/drawing-image-h1.png');
    expect(bytesToBase64(new TextEncoder().encode('png-bytes'))).toBe(btoa('png-bytes'));
    expect(bytesToBase64(new Uint8Array(100_000)).length).toBe(Math.ceil(100_000 / 3) * 4);
  });
});

describe('DrawingInlineBudget', () => {
  const ref = (count: number) => ({ url: `${IMGIX}/${PATH}`, path: PATH, mimeType: 'image/png', count });

  it('counts the replacement at every occurrence: one small picture used N times can pass the length cap', () => {
    const replacement = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024);   // 1 MB, far below the byte cap
    expect(new DrawingInlineBudget(1000).add(ref(1), 768 * 1024, replacement)).toBe(true);
    const many = new DrawingInlineBudget(1000);
    expect(many.add(ref(25), 768 * 1024, replacement)).toBe(false);
    expect(many.projectedLength()).toBeGreaterThan(DRAWING_INLINE_SVG_MAX_LENGTH);
  });

  it('caps the picture bytes read and the number of distinct pictures', () => {
    const budget = new DrawingInlineBudget(0);
    expect(budget.add(ref(1), 16 * 1024 * 1024, 'x')).toBe(false);
    expect(budget.remainingBytes()).toBe(0);
    expect(DrawingInlineBudget.picturesFit(Array.from({ length: DRAWING_INLINE_MAX_PICTURES }, () => ref(1)))).toBe(true);
    expect(DrawingInlineBudget.picturesFit(Array.from({ length: DRAWING_INLINE_MAX_PICTURES + 1 }, () => ref(1)))).toBe(false);
  });
});
