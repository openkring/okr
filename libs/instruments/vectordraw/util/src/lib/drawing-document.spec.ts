import { describe, expect, it } from 'vitest';

import { createEmptyDrawingDocument, DRAWING_FILE_EXTENSION, DRAWING_FORMAT_VERSION, migrateDrawingDocument } from './drawing-document';

describe('drawing-document', () => {
  it('creates an empty document with defaults', () => {
    const doc = createEmptyDrawingDocument();
    expect(doc).toEqual({ format: 'okr-drawing', version: 1, width: 1600, height: 900, background: '#ffffff', fabric: { version: '', objects: [] } });
    expect(DRAWING_FORMAT_VERSION).toBe(1);
    expect(DRAWING_FILE_EXTENSION).toBe('.okrdraw.json');
  });
  it('honours custom size', () => {
    const doc = createEmptyDrawingDocument(800, 600);
    expect([doc.width, doc.height]).toEqual([800, 600]);
  });
  it('migrates a current document as identity', () => {
    const doc = createEmptyDrawingDocument();
    expect(migrateDrawingDocument(doc)).toEqual(doc);
  });
  it('rejects foreign JSON', () => {
    expect(() => migrateDrawingDocument({ type: 'excalidraw' })).toThrow('not an okr drawing');
  });
  it.each([null, undefined, 'text', 42, []])('rejects non-object %s', (raw) => {
    expect(() => migrateDrawingDocument(raw)).toThrow('not an okr drawing');
  });
  it('rejects a document with a broken structure', () => {
    expect(() => migrateDrawingDocument({ format: 'okr-drawing', version: 1, width: 'x', height: 1, background: '', fabric: {} })).toThrow('not an okr drawing');
  });
});
