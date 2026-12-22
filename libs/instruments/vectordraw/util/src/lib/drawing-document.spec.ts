import { describe, expect, it } from 'vitest';

import { DrawingModel } from '@okr/shared-models';

import { createEmptyDrawingDocument, DRAWING_FILE_EXTENSION, DRAWING_FORMAT_VERSION, drawingPayload, getDrawingIndex, migrateDrawingDocument } from './drawing-document';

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

describe('drawing-document meta (R9)', () => {
  const meta = { drawingKey: 'd1', savedAt: '2026-12-22T10:00:00.000Z' };
  it('migrate keeps a well-formed meta', () => {
    const doc = { ...createEmptyDrawingDocument(), meta };
    expect(migrateDrawingDocument(doc).meta).toEqual(meta);
  });
  it('migrate drops a malformed meta instead of rejecting the drawing', () => {
    const doc = { ...createEmptyDrawingDocument(), meta: { drawingKey: 42 } };
    const migrated = migrateDrawingDocument(doc);
    expect(migrated.meta).toBeUndefined();
    expect(migrated.fabric).toEqual({ version: '', objects: [] });
  });
  it('a document without meta stays valid', () => {
    expect(migrateDrawingDocument(createEmptyDrawingDocument()).meta).toBeUndefined();
  });
});

describe('drawingPayload', () => {
  it('ignores meta: two saves of the same content compare equal', () => {
    const a = { ...createEmptyDrawingDocument(), meta: { drawingKey: 'd1', savedAt: '2026-12-22T10:00:00.000Z' } };
    const b = { ...createEmptyDrawingDocument(), meta: { drawingKey: 'd2', savedAt: '2026-12-23T10:00:00.000Z' } };
    expect(drawingPayload(a)).toBe(drawingPayload(b));
    expect(drawingPayload(a)).toBe(drawingPayload(createEmptyDrawingDocument()));
  });
  it('is independent of key order', () => {
    const a = createEmptyDrawingDocument();
    a.fabric.objects = [{ type: 'rect', left: 1, top: 2 }];
    const b = { fabric: { objects: [{ top: 2, left: 1, type: 'rect' }], version: '' }, background: '#ffffff', height: 900, width: 1600, version: 1, format: 'okr-drawing' as const };
    expect(drawingPayload(a)).toBe(drawingPayload(b));
  });
  it('differs when the content differs', () => {
    const a = createEmptyDrawingDocument();
    const b = createEmptyDrawingDocument();
    b.fabric.objects = [{ type: 'circle' }];
    expect(drawingPayload(a)).not.toBe(drawingPayload(b));
    expect(drawingPayload(createEmptyDrawingDocument(800, 600))).not.toBe(drawingPayload(a));
  });
  it('keeps array order (z-order matters)', () => {
    const a = createEmptyDrawingDocument();
    a.fabric.objects = [{ type: 'rect' }, { type: 'circle' }];
    const b = createEmptyDrawingDocument();
    b.fabric.objects = [{ type: 'circle' }, { type: 'rect' }];
    expect(drawingPayload(a)).not.toBe(drawingPayload(b));
  });
});

describe('getDrawingIndex', () => {
  it('indexes the name', () => {
    const d = Object.assign(new DrawingModel('scs'), { name: 'Bootsplan' });
    expect(getDrawingIndex(d)).toBe('n:Bootsplan');
  });
});
