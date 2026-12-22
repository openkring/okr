import { describe, expect, it } from 'vitest';

import { createEmptyDrawingDocument, DrawingDocument } from './drawing-document';
import { readMetadataFromSvg, toSvgWithMetadata } from './drawing-svg-metadata';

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
});
