import { describe, expect, it } from 'vitest';

import { MAX_PERSON_DOCUMENT_BYTES, personDocumentPath, personDocumentsDir, sortPersonDocuments, splitBySize, toPersonDocument } from './person-document.util';

describe('personDocumentPath', () => {
  it('is tenant/<tenant>/person/<person>/documents/<document>', () => {
    expect(personDocumentPath('scs', 'p1', 'd1')).toBe('tenant/scs/person/p1/documents/d1');
  });
  it.each(['', '.', '..', 'a/b'])('refuses %j as a segment', (bad) => {
    expect(() => personDocumentsDir(bad, 'p1')).toThrow();
    expect(() => personDocumentsDir('scs', bad)).toThrow();
    expect(() => personDocumentPath('scs', 'p1', bad)).toThrow();
  });
});

describe('toPersonDocument', () => {
  it('reads the original file name and the upload time', () => {
    expect(toPersonDocument({ name: 'd1', size: 12, timeCreated: '2026-12-31T10:20:30.123Z', customMetadata: { name: 'Bestätigung.pdf' } }))
      .toEqual({ key: 'd1', name: 'Bestätigung.pdf', size: 12, uploadedAt: '20261231102030' });
  });
  it('falls back to the document id and empty values', () => {
    expect(toPersonDocument({ name: 'd1' })).toEqual({ key: 'd1', name: 'd1', size: 0, uploadedAt: '' });
    expect(toPersonDocument({ name: 'd1', customMetadata: { name: '  ' } }).name).toBe('d1');
  });
});

describe('sortPersonDocuments', () => {
  it('sorts newest first, then by name, without changing the input', () => {
    const doc = (key: string, name: string, uploadedAt: string) => ({ key, name, size: 1, uploadedAt });
    const input = [doc('1', 'b', '20260101000000'), doc('2', 'a', '20260101000000'), doc('3', 'c', '20270101000000')];
    expect(sortPersonDocuments(input).map((d) => d.key)).toEqual(['3', '2', '1']);
    expect(input[0].key).toBe('1');
  });
});

describe('splitBySize', () => {
  it('accepts exactly the limit', () => {
    const ok = { size: MAX_PERSON_DOCUMENT_BYTES };
    const big = { size: MAX_PERSON_DOCUMENT_BYTES + 1 };
    expect(splitBySize([ok, big])).toEqual({ accepted: [ok], tooLarge: [big] });
  });
});
