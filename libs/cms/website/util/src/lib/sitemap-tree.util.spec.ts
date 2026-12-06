import { describe, expect, it } from 'vitest';
import { MenuItemModel, WebsiteNode } from '@okr/shared-models';
import { buildAppSitemapRows, buildWebSitemapRows, HOME_NODE_ID, resolveDrop, rowIcon, SitemapRow, subtreeIds, visibleRows, webIcon } from './sitemap-tree.util';

function row(id: string, parentId: string | null, over: Partial<SitemapRow> = {}): SitemapRow {
  const key = id.split('/').pop() as string;
  return { id, key, parentId, depth: parentId === null ? 0 : id.split('/').length - 1, isContainer: false, isDraggable: true, underDisabled: false, ...over };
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

  it('dragging an open container resolves against the collapsed list', () => {
    const rows = [
      row('home', null, { isDraggable: false }), sub('D'), row('D/d1', 'D'), row('D/d2', 'D'), row('Rudern', null), row('Termine', null),
    ];
    // the container is collapsed before the drag starts: its subtree is not in the list
    const v = visibleRows(rows, open());
    expect(v.map(r => r.id)).toEqual(['home', 'D', 'Rudern', 'Termine']);
    expect(resolveDrop(v, open(), 1, 2)).toEqual({ parentId: null, index: 1 });
    expect(resolveDrop(v, open(), 1, 3)).toEqual({ parentId: null, index: 2 });
    expect(resolveDrop(v, open(), 2, 1)).toEqual({ parentId: null, index: 0 });
    // D is already the first draggable row
    expect(resolveDrop(v, open(), 1, 0)).toBeUndefined();
    // the CDK still listed the subtree (no collapse rendered): a drop below d2 lands inside D itself
    const expanded = visibleRows(rows, open('D'));
    expect(resolveDrop(expanded, open('D'), 1, 3)).toBe('refused');
  });
});

function mi(name: string, action: string, menuItems: string[] = [], over: Partial<MenuItemModel> = {}): MenuItemModel {
  return { name, action, menuItems, icon: '', ...over } as unknown as MenuItemModel;
}
function wn(id: string, type: WebsiteNode['type'], over: Partial<WebsiteNode> = {}): WebsiteNode {
  return { id, type, label: id, ...over };
}

describe('sitemap row builders', () => {
  it('app rows start with a non-draggable root', () => {
    const root = mi('main', 'sub', ['a', 'b']);
    const rows = buildAppSitemapRows(root, [root, mi('a', 'sub', ['c']), mi('b', 'navigate'), mi('c', 'navigate')]);
    expect(rows.map((r) => r.id)).toEqual(['main', 'main/a', 'main/a/c', 'main/b']);
    expect(rows[0]).toMatchObject({ parentId: null, depth: 0, isDraggable: false, isContainer: true, parentName: '' });
    expect(rows[1]).toMatchObject({ parentId: 'main', depth: 1, isDraggable: true, isContainer: true, parentName: 'main' });
    expect(rows[2]).toMatchObject({ parentId: 'main/a', depth: 2, isContainer: false, parentName: 'a', key: 'c' });
  });

  it('context menus are skipped, unknown names too', () => {
    const root = mi('main', 'sub', ['ctx', 'ghost', 'a']);
    const rows = buildAppSitemapRows(root, [root, mi('ctx', 'context'), mi('a', 'navigate')]);
    expect(rows.map((r) => r.key)).toEqual(['main', 'a']);
  });

  it('a cycle A→B→A stops', () => {
    const root = mi('main', 'sub', ['A']);
    const A = mi('A', 'sub', ['B']);
    const B = mi('B', 'sub', ['A']);
    expect(buildAppSitemapRows(root, [root, A, B]).map((r) => r.id)).toEqual(['main', 'main/A', 'main/A/B']);
  });

  it('duplicate child names get distinct ids under different parents', () => {
    const root = mi('main', 'sub', ['A', 'B']);
    const rows = buildAppSitemapRows(root, [root, mi('A', 'sub', ['x']), mi('B', 'sub', ['x']), mi('x', 'navigate')]);
    const ids = rows.filter((r) => r.key === 'x').map((r) => r.id);
    expect(ids).toEqual(['main/A/x', 'main/B/x']);
  });

  it('web rows start with home', () => {
    const home = wn('h', 'page');
    const nav = [wn('m', 'menu', { children: [wn('p', 'page')] }), wn('l', 'link')];
    const rows = buildWebSitemapRows(home, nav);
    expect(rows.map((r) => r.id)).toEqual(['h', 'm', 'm/p', 'l']);
    expect(rows[0]).toMatchObject({ parentId: null, parentNodeId: null, isDraggable: false, isContainer: false });
    expect(rows[1]).toMatchObject({ parentId: null, parentNodeId: null, isContainer: true, isDraggable: true, depth: 0 });
    expect(rows[2]).toMatchObject({ parentId: 'm', parentNodeId: 'm', depth: 1, key: 'p' });
    expect(buildWebSitemapRows(undefined, nav)[0].id).toBe('m');
  });

  it('archived menu is not a container', () => {
    const rows = buildWebSitemapRows(undefined, [wn('m', 'menu', { isArchived: true }), wn('n', 'menu')]);
    expect(rows.map((r) => r.isContainer)).toEqual([false, true]);
  });

  it('keeps disabled rows in the sitemap rows', () => {
    const root = mi('main', 'sub', ['a', 'b']);
    const rows = buildAppSitemapRows(root, [root, mi('a', 'sub', ['c'], { isDisabled: true }), mi('b', 'navigate'), mi('c', 'navigate')]);
    expect(rows.map((r) => r.id)).toEqual(['main', 'main/a', 'main/a/c', 'main/b']);
    expect(rows.map((r) => r.underDisabled)).toEqual([false, true, true, false]);
    expect(rows.map((r) => r.isDisabled)).toEqual([false, true, false, false]);
  });

  it('keeps hidden web menus in the sitemap rows', () => {
    const nav = [wn('m', 'menu', { hidden: true, children: [wn('p', 'page')] }), wn('n', 'page')];
    const rows = buildWebSitemapRows(undefined, nav);
    expect(rows.map((r) => r.id)).toEqual(['m', 'm/p', 'n']);
    expect(rows.map((r) => r.underDisabled)).toEqual([true, true, false]);
    expect(rows.map((r) => r.hidden)).toEqual([true, false, false]);
  });

  it('rowIcon falls back by action', () => {
    expect(rowIcon(mi('a', 'navigate', [], { icon: 'star' }))).toBe('star');
    expect(rowIcon(mi('a', 'sub'))).toBe('folder');
    expect(rowIcon(mi('a', 'browse'))).toBe('link');
    expect(rowIcon(mi('a', 'navigate'))).toBe('document');
    expect(rowIcon(mi('a', 'call'))).toBe('menu');
  });

  it('webIcon: home row, then by node type', () => {
    expect(webIcon(wn(HOME_NODE_ID, 'page'))).toBe('home');
    expect(webIcon(wn('m', 'menu'))).toBe('folder');
    expect(webIcon(wn('p', 'page'))).toBe('document');
    expect(webIcon(wn('l', 'link'))).toBe('link');
  });
});
