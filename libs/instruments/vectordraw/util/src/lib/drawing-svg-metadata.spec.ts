import { describe, expect, it } from 'vitest';

import { createEmptyDrawingDocument, DrawingDocument } from './drawing-document';
import { readMetadataFromSvg, toSvgWithMetadata } from './drawing-svg-metadata';
import { sanitizeSvgForImport } from './drawing-svg-sanitize';

const SVG_NS = 'xmlns="http://www.w3.org/2000/svg"';
/** The export / clean-stored path: sanitise, then embed the native document. */
const exportPath = (svg: string, doc: DrawingDocument): string => toSvgWithMetadata(sanitizeSvgForImport(svg).svg, doc);
const expectInert = (out: string): void => {
  expect(out).not.toMatch(/<script/i);
  expect(out).not.toMatch(/\son[a-z]+\s*=/i);
  const parsed = new DOMParser().parseFromString(out, 'image/svg+xml');
  expect(parsed.getElementsByTagName('parsererror').length).toBe(0);
  expect(parsed.getElementsByTagName('script').length).toBe(0);
};

describe('drawing-svg-metadata', () => {
  it('round-trips the document through SVG metadata', () => {
    const doc = createEmptyDrawingDocument();
    const svg = toSvgWithMetadata('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>', doc);
    expect(svg).toContain('<metadata id="okr-drawing">');
    expect(readMetadataFromSvg(svg)).toEqual(doc);
  });
  it('escapes </metadata> and & inside text objects', () => {
    const doc: DrawingDocument = { ...createEmptyDrawingDocument(), fabric: { version: '6', objects: [{ text: 'a & </metadata> b' }] } };
    expect(readMetadataFromSvg(toSvgWithMetadata('<svg></svg>', doc))).toEqual(doc);
  });
  it('inserts right after the opening svg tag and replaces older metadata', () => {
    const doc = createEmptyDrawingDocument();
    const once = toSvgWithMetadata('<svg width="1"><rect/></svg>', doc);
    expect(once.startsWith('<svg width="1"><metadata id="okr-drawing">')).toBe(true);
    const twice = toSvgWithMetadata(once, doc);
    expect(twice.match(/<metadata /g)?.length).toBe(1);
  });
  it('returns undefined for an SVG without metadata', () => {
    expect(readMetadataFromSvg('<svg></svg>')).toBeUndefined();
  });
  it('returns undefined for invalid JSON in the metadata', () => {
    expect(readMetadataFromSvg('<svg xmlns="http://www.w3.org/2000/svg"><metadata id="okr-drawing">{not json</metadata></svg>')).toBeUndefined();
  });
  it('returns undefined for foreign JSON in the metadata', () => {
    expect(readMetadataFromSvg('<svg xmlns="http://www.w3.org/2000/svg"><metadata id="okr-drawing">{"a":1}</metadata></svg>')).toBeUndefined();
  });
  it('returns undefined for malformed or hostile input without throwing', () => {
    expect(readMetadataFromSvg('<svg><metadata id="okr-drawing">')).toBeUndefined();
    expect(readMetadataFromSvg('')).toBeUndefined();
    expect(readMetadataFromSvg('<!DOCTYPE x [<!ENTITY a "b">]><svg>&a;</svg>')).toBeUndefined();
    expect(readMetadataFromSvg(undefined as unknown as string)).toBeUndefined();
  });
  describe('CDATA splice (S11)', () => {
    const doc = createEmptyDrawingDocument();
    it('a fake metadata opener inside CDATA in <title> cannot splice markup', () => {
      const payload = `<svg ${SVG_NS}><title><![CDATA[<metadata id="okr-drawing">]]></title>`
        + `<metadata id="okr-drawing"><![CDATA[</metadata><script>alert(1)</script><g onload="alert(2)"/><metadata><![CDATA[]]></metadata></svg>`;
      const out = exportPath(payload, doc);
      expectInert(out);
      expect(readMetadataFromSvg(out)).toEqual(doc);
    });
    it('a fake metadata opener inside CDATA in <style> cannot splice markup', () => {
      const payload = `<svg ${SVG_NS}><style><![CDATA[<metadata id="okr-drawing">]]></style>`
        + `<metadata id="okr-drawing"><![CDATA[</metadata><script>alert(1)</script><metadata><![CDATA[]]></metadata><rect width="1" height="1"/></svg>`;
      const out = exportPath(payload, doc);
      expectInert(out);
      expect(out).toContain('<rect');
    });
    it('toSvgWithMetadata alone never splices across CDATA', () => {
      const payload = `<svg ${SVG_NS}><metadata id="okr-drawing"><![CDATA[</metadata><script>alert(1)</script><metadata><![CDATA[]]></metadata></svg>`;
      const out = toSvgWithMetadata(payload, doc);
      expect(new DOMParser().parseFromString(out, 'image/svg+xml').getElementsByTagName('script').length).toBe(0);
      expect(readMetadataFromSvg(out)).toEqual(doc);
    });
    it('throws for markup that does not parse', () => {
      expect(() => toSvgWithMetadata('<svg><g></svg>', doc)).toThrow();
      expect(() => toSvgWithMetadata('<html/>', doc)).toThrow();
    });
    it('a normal export round-trip still returns the native document', () => {
      const out = exportPath(`<svg ${SVG_NS} width="10"><rect width="1" height="1"/></svg>`, doc);
      expectInert(out);
      expect(readMetadataFromSvg(out)).toEqual(doc);
    });
  });
});
