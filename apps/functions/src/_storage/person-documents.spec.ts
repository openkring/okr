import { beforeEach, describe, expect, it, vi } from 'vitest';

const getFiles = vi.hoisted(() => vi.fn());
vi.mock('./private-bucket', () => ({ privateBucket: () => ({ getFiles }) }));

import { deletePersonDocuments, personDocumentsPrefix, planExportDocuments } from './person-documents';

beforeEach(() => vi.clearAllMocks());

describe('personDocumentsPrefix', () => {
  it('ends with a slash, so p1 never matches p10', () => {
    expect(personDocumentsPrefix('scs', 'p1')).toBe('tenant/scs/person/p1/documents/');
  });
  it.each(['', '.', '..', 'a/b'])('refuses %j as a segment', (bad) => {
    expect(() => personDocumentsPrefix(bad, 'p1')).toThrow();
    expect(() => personDocumentsPrefix('scs', bad)).toThrow();
  });
});

describe('deletePersonDocuments', () => {
  it('deletes every file of the folder and counts them', async () => {
    const files = [{ delete: vi.fn() }, { delete: vi.fn() }];
    getFiles.mockResolvedValue([files]);
    expect(await deletePersonDocuments('scs', 'p1')).toBe(2);
    expect(getFiles).toHaveBeenCalledWith({ prefix: 'tenant/scs/person/p1/documents/' });
    for (const f of files) expect(f.delete).toHaveBeenCalledWith({ ignoreNotFound: true });
  });
  it('fails when a file cannot be deleted', async () => {
    getFiles.mockResolvedValue([[{ delete: vi.fn().mockRejectedValue(new Error('storage down')) }]]);
    await expect(deletePersonDocuments('scs', 'p1')).rejects.toThrow('storage down');
  });
  it('never lists without a person key', async () => {
    await expect(deletePersonDocuments('scs', '')).rejects.toThrow();
    expect(getFiles).not.toHaveBeenCalled();
  });
});

describe('planExportDocuments', () => {
  const doc = (id: string, name: string, size = 1) => ({ id, name, size });
  it('keeps the names and separates equal ones', () => {
    expect(planExportDocuments([doc('1', 'Kurs.pdf'), doc('2', 'kurs.pdf')]).included)
      .toEqual([{ id: '1', entry: 'documents/Kurs.pdf' }, { id: '2', entry: 'documents/2-kurs.pdf' }]);
  });
  it('keeps a name inside the folder', () => {
    expect(planExportDocuments([doc('1', '../../x.pdf'), doc('2', '..')]).included.map((d) => d.entry))
      .toEqual(['documents/-..-x.pdf', 'documents/2']);
  });
  it('leaves out what would make the ZIP too large and names it', () => {
    const plan = planExportDocuments([doc('1', 'a', 6), doc('2', 'b', 6), doc('3', 'c', 4)], 10);
    expect(plan.included.map((d) => d.id)).toEqual(['1', '3']);
    expect(plan.skipped).toEqual(['b']);
  });
});
