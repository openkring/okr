import { describe, expect, it } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

import { loadFolderRows } from './folder-galleries-loader';

/** A Firestore stub: collection(c).where(...).select(...).get(); records every query. */
function stubDb(data: Record<string, { id: string; data: Record<string, unknown> }[]>) {
  const queries: { collection: string; where: unknown[]; select: string[] }[] = [];
  const db = {
    collection: (c: string) => ({
      where: (f: string, op: string, v: unknown) => ({
        select: (...fields: string[]) => ({
          get: async () => {
            queries.push({ collection: c, where: [f, op, v], select: fields });
            return { docs: (data[c] ?? []).map((d) => ({ id: d.id, data: () => d.data })) };
          },
        }),
      }),
    }),
  } as unknown as Firestore;
  return { db, queries };
}

describe('loadFolderRows', () => {
  it('maps folders and docs with defaults for legacy fields', async () => {
    const { db, queries } = stubDb({
      folders: [
        { id: 'natur', data: { name: 'natur', title: 'Natur', description: 'Pflanzen', parents: ['bka-album'], sortOrder: 2, coverDocumentKey: 'd1', isArchived: false } },
        // legacy: only a name
        { id: 'usa', data: { name: 'usa' } },
        // a non-numeric sortOrder is ignored, wrong types fall back
        { id: 'odd', data: { name: 7, parents: 'bka-album', sortOrder: '3', isArchived: 'yes' } },
      ],
      docs: [
        {
          id: 'd1',
          data: { folderKeys: ['natur'], fullPath: 'tenant/bka/a.jpg', title: 'Blume', description: 'Eine Blume', altText: 'Rote Blume', credit: 'Foto: B.', mimeType: 'image/jpeg', isArchived: false },
        },
        // legacy: no altText, credit, mimeType
        { id: 'd2', data: { folderKeys: ['usa'], fullPath: 'tenant/bka/b.png' } },
      ],
    });

    const { folders, docs } = await loadFolderRows(db, ['bka']);

    expect(folders).toEqual([
      { okey: 'natur', name: 'natur', title: 'Natur', description: 'Pflanzen', parents: ['bka-album'], sortOrder: 2, coverDocumentKey: 'd1', isArchived: false },
      { okey: 'usa', name: 'usa', title: '', description: '', parents: [], coverDocumentKey: '', isArchived: false },
      { okey: 'odd', name: '', title: '', description: '', parents: [], coverDocumentKey: '', isArchived: false },
    ]);
    expect(folders[1]).not.toHaveProperty('sortOrder');
    expect(docs).toEqual([
      { okey: 'd1', folderKeys: ['natur'], fullPath: 'tenant/bka/a.jpg', title: 'Blume', description: 'Eine Blume', altText: 'Rote Blume', credit: 'Foto: B.', mimeType: 'image/jpeg', isArchived: false },
      { okey: 'd2', folderKeys: ['usa'], fullPath: 'tenant/bka/b.png', title: '', description: '', altText: '', credit: '', mimeType: '', isArchived: false },
    ]);

    // exactly two tenant-scoped reads, projected to the fields the render needs (no author, hash, owner …)
    expect(queries.map((q) => [q.collection, q.where])).toEqual([
      ['folders', ['tenants', 'array-contains-any', ['bka']]],
      ['docs', ['tenants', 'array-contains-any', ['bka']]],
    ]);
    expect(queries[1].select).not.toContain('authorName');
    expect(queries[1].select).toEqual(expect.arrayContaining(['folderKeys', 'fullPath', 'altText', 'credit', 'mimeType', 'isArchived']));
  });

  it('reads nothing without tenants and caps the tenants at 30', async () => {
    const empty = stubDb({});
    expect(await loadFolderRows(empty.db, [])).toEqual({ folders: [], docs: [] });
    expect(empty.queries).toHaveLength(0);

    const many = stubDb({});
    await loadFolderRows(many.db, Array.from({ length: 35 }, (_, i) => `t${i}`));
    expect((many.queries[0].where[2] as string[]).length).toBe(30);
  });
});
