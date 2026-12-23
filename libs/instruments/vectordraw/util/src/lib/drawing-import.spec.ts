import { describe, expect, it } from 'vitest';

import { createEmptyDrawingDocument, DrawingDocument, migrateDrawingDocument } from './drawing-document';
import { sanitizeDrawingDocument } from './drawing-document-sanitize';
import {
  classifyImport, drawingFileName, droppedFeatures, FORBIDDEN_SVG_FEATURES, importTooLarge, MAX_IMPORT_BYTES, replaceDataUrls,
  replaceDataUrlsInSvg, stripDataUrls,
} from './drawing-import';
import { readMetadataFromSvg, toSvgWithMetadata } from './drawing-svg-metadata';
import { sanitizeSvgForImport } from './drawing-svg-sanitize';

const ORIGINS = ['https://okr.imgix.net'];
const PNG = 'data:image/png;base64,AAA';
const JPG = 'data:image/jpeg;base64,BBB';

function docWith(objects: unknown[]): DrawingDocument {
  return { ...createEmptyDrawingDocument(), fabric: { version: '6', objects } };
}

describe('classifyImport', () => {
  it('classifies by extension and type', () => {
    expect(classifyImport({ name: 'a.svg', type: 'image/svg+xml' })).toBe('svg');
    expect(classifyImport({ name: 'a.okrdraw.json', type: 'application/json' })).toBe('native');
    expect(classifyImport({ name: 'a.png', type: 'image/png' })).toBe('raster');
    expect(classifyImport({ name: 'a.pdf', type: 'application/pdf' })).toBe('unsupported');
  });

  it('falls back to the extension when the browser reports no type', () => {
    expect(classifyImport({ name: 'Plan.SVG', type: '' })).toBe('svg');
    expect(classifyImport({ name: 'plan.okrdraw (1).json', type: '' })).toBe('native');
    expect(classifyImport({ name: 'foto.JPG', type: '' })).toBe('raster');
    expect(classifyImport({ name: 'foto.webp', type: '' })).toBe('raster');
  });

  it('does not take formats the canvas cannot show as raster', () => {
    expect(classifyImport({ name: 'foto.heic', type: 'image/heic' })).toBe('unsupported');
    expect(classifyImport({ name: 'scan.tiff', type: 'image/tiff' })).toBe('unsupported');
    expect(classifyImport({ name: 'noname', type: '' })).toBe('unsupported');
  });
});

describe('importTooLarge', () => {
  it('caps editable files at 10 MB and images at 20 MB', () => {
    expect(MAX_IMPORT_BYTES.svg).toBe(10 * 1024 * 1024);
    expect(importTooLarge({ size: 10 * 1024 * 1024 }, 'svg')).toBe(false);
    expect(importTooLarge({ size: 10 * 1024 * 1024 + 1 }, 'native')).toBe(true);
    expect(importTooLarge({ size: 15 * 1024 * 1024 }, 'raster')).toBe(false);
    expect(importTooLarge({ size: 21 * 1024 * 1024 }, 'raster')).toBe(true);
  });
});

describe('stripDataUrls', () => {
  it('finds every data: URL so it can be uploaded first', () => {
    const doc = { ...createEmptyDrawingDocument(), fabric: { version: '6', objects: [{ type: 'image', src: 'data:image/png;base64,AAA' }] } };
    expect(stripDataUrls(doc).dataUrls).toEqual(['data:image/png;base64,AAA']);
  });

  it('finds them in groups, clip paths and pattern fills, each once', () => {
    const doc = docWith([
      { type: 'group', objects: [{ type: 'image', src: PNG }, { type: 'image', src: JPG }] },
      { type: 'rect', fill: { type: 'pattern', source: PNG } },
      { type: 'rect', clipPath: { type: 'image', src: JPG } },
      { type: 'image', src: 'https://okr.imgix.net/a.png' },
    ]);
    expect(stripDataUrls(doc).dataUrls).toEqual([PNG, JPG]);
  });

  it('ignores text that merely looks like a data URL', () => {
    const doc = docWith([{ type: 'textbox', text: PNG }]);
    expect(stripDataUrls(doc).dataUrls).toEqual([]);
  });

  it('returns a copy: the input is never changed', () => {
    const doc = docWith([{ type: 'image', src: PNG }]);
    const result = stripDataUrls(doc);
    expect(result.doc).toEqual(doc);
    expect(result.doc).not.toBe(doc);
    expect(result.doc.fabric.objects[0]).not.toBe(doc.fabric.objects[0]);
  });
});

describe('replaceDataUrls', () => {
  it('replaces every data: URL with its uploaded URL', () => {
    const doc = docWith([{ type: 'image', src: PNG }, { type: 'rect', fill: { type: 'pattern', source: PNG } }]);
    const out = replaceDataUrls(doc, { [PNG]: 'https://okr.imgix.net/p.png' });
    expect(stripDataUrls(out).dataUrls).toEqual([]);
    expect(JSON.stringify(out)).toContain('https://okr.imgix.net/p.png');
    expect(JSON.stringify(doc)).toContain(PNG);   // input untouched
  });

  it('refuses to leave a data: URL behind', () => {
    const doc = docWith([{ type: 'image', src: PNG }, { type: 'image', src: JPG }]);
    expect(() => replaceDataUrls(doc, { [PNG]: 'https://okr.imgix.net/p.png' })).toThrow();
  });
});

describe('replaceDataUrlsInSvg', () => {
  it('replaces the uploaded data URLs in the svg markup', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><image href="${PNG}"/><image xlink:href="${PNG}"/></svg>`;
    const out = replaceDataUrlsInSvg(svg, { [PNG]: 'https://okr.imgix.net/p.png' });
    expect(out).not.toContain('data:');
    expect(out.split('https://okr.imgix.net/p.png').length).toBe(3);
  });
});

describe('droppedFeatures', () => {
  it('names dropped features in groups a reader understands, each once, in a fixed order', () => {
    expect(droppedFeatures(['externalLinks', 'script', 'eventHandlers', 'foreignObject', 'filter', 'mask'])).toEqual(
      ['scripts', 'embedded', 'links', 'effects'],
    );
  });

  it('groups images, animations and unknown content', () => {
    expect(droppedFeatures(['image', 'src', 'animate', 'feGaussianBlur', 'type:Foo', 'blink'])).toEqual(['effects', 'images', 'other']);
  });

  it('does not report what nobody sees, nor an unreadable file', () => {
    expect(droppedFeatures(['ids', 'metadata', 'invalid'])).toEqual([]);
  });

  it('covers every forbidden svg feature', () => {
    expect(FORBIDDEN_SVG_FEATURES).toEqual(['script', 'foreignObject', 'on*', 'external href']);
  });
});

describe('drawingFileName', () => {
  it('builds the download name per format', () => {
    expect(drawingFileName('Plan Bootshaus', 'svg')).toBe('Plan Bootshaus.svg');
    expect(drawingFileName('Plan Bootshaus', 'native')).toBe('Plan Bootshaus.okrdraw.json');
    expect(drawingFileName('Plan Bootshaus', 'png')).toBe('Plan Bootshaus.png');
    expect(drawingFileName('Plan Bootshaus', 'pdf')).toBe('Plan Bootshaus.pdf');
  });

  it('removes characters a file system rejects and falls back to a default', () => {
    expect(drawingFileName('a/b:c*d?"<>|', 'svg')).toBe('a_b_c_d_____.svg');
    expect(drawingFileName('   ', 'png')).toBe('drawing.png');
    expect(drawingFileName('x'.repeat(300), 'svg')).toBe('x'.repeat(100) + '.svg');
  });
});

/**
 * Review Focus 3 / ruling R18: the canvas test (jsdom + fabric) cannot run, so the hostile payload is pinned on the
 * util paths every import goes through — the SVG sanitiser, the embedded native document and the export embed.
 */
describe('hostile import payload (R18)', () => {
  const FORBIDDEN = ['<script', 'onload', 'foreignObject', 'https://evil'];
  const HOSTILE_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100" onload="alert(0)">' +
    '<script>alert(1)</script>' +
    '<rect width="10" height="10" onload="alert(2)"/>' +
    '<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>' +
    '<image href="https://evil.example/a.png" width="10" height="10"/>' +
    '<image xlink:href="https://evil.example/b.png" width="10" height="10"/>' +
    '<rect width="5" height="5" style="fill: url(https://evil.example/c.svg#p)"/>' +
    '</svg>';
  const expectClean = (text: string): void => {
    for (const bad of FORBIDDEN) expect(text).not.toContain(bad);
  };

  it('a foreign svg keeps none of it and names what was dropped', () => {
    const { svg, dropped } = sanitizeSvgForImport(HOSTILE_SVG, ORIGINS);
    expect(svg).toContain('<rect');
    expectClean(svg);
    expect(droppedFeatures(dropped)).toEqual(expect.arrayContaining(['scripts', 'embedded', 'links']));
  });

  it('an embedded native document keeps none of it', () => {
    const hostileDoc = docWith([
      { type: 'image', src: 'https://evil.example/a.png' },
      { type: 'rect', id: 'x" onload="alert(1)', width: 10, height: 10 },
      { type: 'foreignObject', html: '<script>alert(1)</script>' },
      { type: 'rect', fill: { type: 'pattern', source: 'https://evil.example/p.png' } },
      { type: 'group', objects: [{ type: 'image', src: 'javascript:alert(1)' }] },
    ]);
    const carrier = toSvgWithMetadata(sanitizeSvgForImport(HOSTILE_SVG, ORIGINS).svg, hostileDoc);
    const native = readMetadataFromSvg(carrier);
    expect(native).toBeDefined();
    const { doc } = sanitizeDrawingDocument(native as DrawingDocument, ORIGINS);
    expectClean(JSON.stringify(doc));
    expect(JSON.stringify(doc)).not.toContain('javascript:');
    // and what the canvas would export again: sanitised svg + sanitised document
    expectClean(toSvgWithMetadata(sanitizeSvgForImport(HOSTILE_SVG, ORIGINS).svg, doc));
  });

  it('a native .okrdraw.json file keeps none of it', () => {
    const raw = JSON.stringify(docWith([
      { type: 'image', src: 'https://evil.example/a.png' },
      { type: 'rect', width: 10, height: 10, onload: 'alert(1)' },
      { type: 'foreignObject' },
      { type: 'text', text: 'ok', fontFamily: 'x"><script>alert(1)</script>' },
    ]));
    const { doc } = sanitizeDrawingDocument(migrateDrawingDocument(JSON.parse(raw)), ORIGINS);
    expectClean(JSON.stringify(doc));
  });
});
