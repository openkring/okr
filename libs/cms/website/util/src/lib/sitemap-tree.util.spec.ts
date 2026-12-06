import { describe, expect, it } from 'vitest';
import { resolveDrop, SitemapRow, subtreeIds, visibleRows } from './sitemap-tree.util';

function row(id: string, parentId: string | null, over: Partial<SitemapRow> = {}): SitemapRow {
  const key = id.split('/').pop() as string;
  return { id, key, parentId, depth: parentId === null ? 0 : id.split('/').length - 1, isContainer: false, isDraggable: true, ...over };
}
const sub = (id: string, parentId: string | null = null): SitemapRow => row(id, parentId, { isContainer: true });
const open = (...ids: string[]) => new Set(ids);

describe('sitemap tree util', () => {
  it('visibleRows hides children of closed containers', () => {
    const rows = [sub('A'), row('A/x', 'A'), row('B', null)];
    expect(visibleRows(rows, open()).map((r) => r.id)).toEqual(['A', 'B']);
    expect(visibleRows(rows, open('A')).map((r) => r.id)).toEqual(['A', 'A/x', 'B']);
  });

  it('duplicate names get distinct path ids', () => {
    const rows = [sub('A'), row('A/x', 'A'), sub('B'), row('B/x', 'B')];
    const ids = rows.filter((r) => r.key === 'x').map((r) => r.id);
    expect(new Set(ids).size).toBe(2);
    expect(visibleRows(rows, open('A', 'B')).map((r) => r.id)).toEqual(['A', 'A/x', 'B', 'B/x']);
  });

  it('subtreeIds returns the id and all descendants', () => {
    const rows = [sub('A'), sub('A/x', 'A'), row('A/x/y', 'A/x'), row('B', null)];
    expect([...subtreeIds(rows, 'A')].sort()).toEqual(['A', 'A/x', 'A/x/y']);
  });

  it('drop below an open container becomes its first child', () => {
    const v = [sub('A'), row('A/x', 'A'), row('B', null)];
    expect(resolveDrop(v, open('A'), 2, 1)).toEqual({ parentId: 'A', index: 0 });
  });

  it('drop below a closed container becomes its sibling', () => {
    const v = [sub('A'), row('B', null), row('C', null)];
    expect(resolveDrop(v, open(), 2, 1)).toEqual({ parentId: null, index: 1 });
  });

  it('drop below last child of open container stays inside', () => {
    expect(resolveDrop([sub('A'), row('A/x', 'A'), row('B', null)], open('A'), 2, 2)).toBeUndefined();
    const v = [sub('A'), row('A/x', 'A'), row('A/y', 'A'), row('B', null)];
    expect(resolveDrop(v, open('A'), 1, 2)).toEqual({ parentId: 'A', index: 1 });
  });

  it('drop at the very top becomes first top-level row', () => {
    const v = [row('A', null), row('B', null)];
    expect(resolveDrop(v, open(), 1, 0)).toEqual({ parentId: null, index: 0 });
  });

  it('drop at/above a non-container home row lands first top-level', () => {
    const v = [row('home', null, { isDraggable: false }), row('A', null), row('B', null)];
    expect(resolveDrop(v, open(), 2, 0)).toEqual({ parentId: null, index: 0 });
    expect(resolveDrop(v, open(), 2, 1)).toEqual({ parentId: null, index: 0 });
  });

  it('drop at/above an open non-draggable root lands as its first child', () => {
    const v = [sub('root', null), row('root/A', 'root'), row('root/B', 'root')];
    v[0].isDraggable = false;
    expect(resolveDrop(v, open('root'), 2, 0)).toEqual({ parentId: 'root', index: 0 });
    expect(resolveDrop(v, open('root'), 2, 1)).toEqual({ parentId: 'root', index: 0 });
  });

  it('sibling index never counts non-draggable rows', () => {
    const v = [row('home', null, { isDraggable: false }), row('A', null), row('B', null), row('C', null)];
    expect(resolveDrop(v, open(), 3, 2)).toEqual({ parentId: null, index: 1 });
  });

  it('drop into own subtree is refused', () => {
    const v = [sub('A'), sub('A/x', 'A'), row('A/x/y', 'A/x'), row('B', null)];
    // subtree not hidden by the caller: dragging A below A/x
    expect(resolveDrop(v, open('A', 'A/x'), 0, 1)).toBe('refused');
  });

  it('non-container rows never adopt children', () => {
    const v = [row('A', null), row('B', null), row('C', null)];
    expect(resolveDrop(v, open('A'), 2, 1)).toEqual({ parentId: null, index: 1 });
  });

  it('same place returns undefined', () => {
    const v = [row('A', null), row('B', null)];
    expect(resolveDrop(v, open(), 1, 1)).toBeUndefined();
  });

  it('a move that resolves to the current position returns undefined', () => {
    const v = [row('A', null), row('B', null), row('C', null)];
    expect(resolveDrop(v, open(), 1, 0)).toEqual({ parentId: null, index: 0 });
    expect(resolveDrop([row('A', null), row('B', null)], open(), 0, 0)).toBeUndefined();
  });
});
