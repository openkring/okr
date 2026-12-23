import { describe, expect, it } from 'vitest';

import {
  assertDocumentRequestMode, assertDrawingReadable, buildDrawingPdfHtml, drawingPageOrientation, drawingPdfSvgPath,
} from './drawing-pdf';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code;
  }
  return undefined;
}

describe('assertDocumentRequestMode', () => {
  it('rejects drawingKey together with html or templateId', () => {
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'd1', html: '<p/>' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'd1', templateId: 't1' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'd1', templateId: 't1', html: '<p/>' }))).toBe('invalid-argument');
  });

  it('rejects templateId together with html, and a request with none of them', () => {
    expect(codeOf(() => assertDocumentRequestMode({ templateId: 't1', html: '<p/>' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({}))).toBe('invalid-argument');
  });

  it('rejects a drawingKey that is no plain document id', () => {
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 'a/b' }))).toBe('invalid-argument');
    expect(codeOf(() => assertDocumentRequestMode({ drawingKey: 42 as unknown as string }))).toBe('invalid-argument');
  });

  it('names the mode of a valid request', () => {
    expect(assertDocumentRequestMode({ drawingKey: 'd1' })).toBe('drawing');
    expect(assertDocumentRequestMode({ templateId: 't1' })).toBe('template');
    expect(assertDocumentRequestMode({ html: '<p/>' })).toBe('html');
  });
});

describe('assertDrawingReadable', () => {
  const drawing = (roleNeeded: string | undefined, tenants = ['scs']) => ({ roleNeeded, tenants }) as never;

  it('denies a caller without the drawing roleNeeded', () => {
    expect(codeOf(() => assertDrawingReadable(drawing('treasurer'), { registered: true }, 'scs'))).toBe('permission-denied');
    expect(codeOf(() => assertDrawingReadable(drawing('registered'), undefined, 'scs'))).toBe('permission-denied');
  });

  it('denies a drawing of another tenant', () => {
    expect(codeOf(() => assertDrawingReadable(drawing('public', ['other']), { admin: true }, 'scs'))).toBe('permission-denied');
    expect(codeOf(() => assertDrawingReadable(drawing('registered', []), { registered: true }, 'scs'))).toBe('permission-denied');
  });

  it('allows the drawing role, a public role and a content manager', () => {
    expect(() => assertDrawingReadable(drawing('treasurer'), { treasurer: true }, 'scs')).not.toThrow();
    expect(() => assertDrawingReadable(drawing('public'), undefined, 'scs')).not.toThrow();
    expect(() => assertDrawingReadable(drawing('none'), {}, 'scs')).not.toThrow();
    expect(() => assertDrawingReadable(drawing('anonymous'), { registered: true }, 'scs')).not.toThrow();
    for (const cm of ['contentAdmin', 'privileged', 'admin']) {
      expect(() => assertDrawingReadable(drawing('treasurer'), { [cm]: true }, 'scs')).not.toThrow();
    }
  });

  it('an absent roleNeeded means registered', () => {
    expect(() => assertDrawingReadable(drawing(undefined), { registered: true }, 'scs')).not.toThrow();
    expect(codeOf(() => assertDrawingReadable(drawing(undefined), {}, 'scs'))).toBe('permission-denied');
  });
});

describe('drawingPdfSvgPath', () => {
  const base = { okey: 'd1', documentKey: 'v1', updatedAt: '2026-12-22T10:11:12.345Z', isArchived: false };

  it('is the stored SVG of the current version', () => {
    expect(drawingPdfSvgPath(base as never, 'scs')).toBe('tenant/scs/document/d1-2026-12-22T10-11-12-345Z.svg');
  });

  it('an archived drawing is not found', () => {
    expect(codeOf(() => drawingPdfSvgPath({ ...base, isArchived: true } as never, 'scs'))).toBe('not-found');
  });

  it('a drawing without a version is a failed precondition', () => {
    expect(codeOf(() => drawingPdfSvgPath({ ...base, documentKey: '' } as never, 'scs'))).toBe('failed-precondition');
    expect(codeOf(() => drawingPdfSvgPath({ ...base, updatedAt: '' } as never, 'scs'))).toBe('failed-precondition');
  });

  it('refuses an updatedAt that is no save time', () => {
    expect(codeOf(() => drawingPdfSvgPath({ ...base, updatedAt: '../../x' } as never, 'scs'))).toBe('failed-precondition');
  });
});

describe('drawingPageOrientation', () => {
  it('landscape for wide drawings, portrait otherwise', () => {
    expect(drawingPageOrientation(1600, 900)).toBe('landscape');
    expect(drawingPageOrientation(900, 1600)).toBe('portrait');
    expect(drawingPageOrientation(1000, 1000)).toBe('portrait');
    expect(drawingPageOrientation(0, 0)).toBe('portrait');
  });
});

describe('buildDrawingPdfHtml', () => {
  it('escapes the title in the HTML wrapper', () => {
    expect(buildDrawingPdfHtml('<svg/>', '<b>x</b>')).not.toContain('<b>x</b>');
    expect(buildDrawingPdfHtml('<svg/>', '<b>x</b>')).toContain('&lt;b&gt;x&lt;/b&gt;');
  });

  it('embeds the SVG as a data: image, never inline', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    const html = buildDrawingPdfHtml(svg, 'T');
    expect(html).not.toContain('<svg');
    expect(html).not.toContain('<script');
    expect(html).toContain(`<img src="data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}"`);
  });
});
