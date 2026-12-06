import { WebsiteModel, type WebsiteNode } from '@okr/shared-models';

import {
  archiveNode, findNode, findParentId, insertNode, moveNode, newNodeId,
  reorderSiblings, setNodeHidden, slugForSite, slugify, uniqueSlug, updateNode, webParentOptions,
} from './website-tree.util';

const page = (id: string, slug: string, pageKey = `p-${id}`): WebsiteNode => ({ id, type: 'page', label: id, slug, pageKey });
const menu = (id: string, children: WebsiteNode[] = []): WebsiteNode => ({ id, type: 'menu', label: id, children });

const tree = (): WebsiteNode[] => [
  menu('m1', [page('a', 'a'), menu('m2', [page('b', 'b')])]),
  page('c', 'c'),
  menu('m3'),
];

describe('find / insert / update', () => {
  it('finds nodes and parents', () => {
    expect(findNode(tree(), 'b')?.id).toBe('b');
    expect(findNode(tree(), 'zz')).toBeUndefined();
    expect(findParentId(tree(), 'b')).toBe('m2');
    expect(findParentId(tree(), 'c')).toBeNull();
  });
  it('inserts at an index without mutating', () => {
    const t = tree();
    const r = insertNode(t, 'm1', page('n', 'n'), 0);
    expect(findNode(r, 'm1')?.children?.[0].id).toBe('n');
    expect(findNode(t, 'm1')?.children?.length).toBe(2);
    expect(insertNode(t, null, page('n', 'n')).at(-1)?.id).toBe('n');
  });
  it('updates a node', () => {
    expect(findNode(updateNode(tree(), 'b', { label: 'X' }), 'b')?.label).toBe('X');
  });
});

describe('moveNode', () => {
  it('throws when moving into itself or a descendant', () => {
    expect(() => moveNode(tree(), 'm1', 'm1', 0)).toThrow('website.move.intoSelf');
    expect(() => moveNode(tree(), 'm1', 'm2', 0)).toThrow('website.move.intoSelf');
  });
  it('throws when the target is a page', () => {
    expect(() => moveNode(tree(), 'a', 'c', 0)).toThrow('website.move.notMenu');
  });
  it('throws when the target menu is archived', () => {
    const t = tree();
    t[2] = { ...t[2], isArchived: true };
    expect(() => moveNode(t, 'c', 'm3', 0)).toThrow('website.move.notMenu');
  });
  it('moves to top level index 0 and removes from old parent', () => {
    const r = moveNode(tree(), 'b', null, 0);
    expect(r[0].id).toBe('b');
    expect(findNode(r, 'm2')?.children).toEqual([]);
  });
  it('moves into a menu', () => {
    const r = moveNode(tree(), 'c', 'm3', 0);
    expect(findNode(r, 'm3')?.children?.[0].id).toBe('c');
    expect(r.some((n) => n.id === 'c')).toBe(false);
  });
});

describe('reorderSiblings', () => {
  it('reorders top level and nested', () => {
    expect(reorderSiblings(tree(), null, 0, 2).map((n) => n.id)).toEqual(['c', 'm3', 'm1']);
    const r = reorderSiblings(tree(), 'm1', 0, 1);
    expect(findNode(r, 'm1')?.children?.map((n) => n.id)).toEqual(['m2', 'a']);
  });
});

describe('archiveNode', () => {
  it('archives a menu subtree only', () => {
    const r = archiveNode(tree(), 'm1');
    expect(findNode(r, 'm1')?.isArchived).toBe(true);
    expect(findNode(r, 'a')?.isArchived).toBe(true);
    expect(findNode(r, 'b')?.isArchived).toBe(true);
    expect(findNode(r, 'c')?.isArchived).toBeUndefined();
    expect(findNode(r, 'm3')?.isArchived).toBeUndefined();
  });
});

describe('slugs', () => {
  it('slugify', () => {
    expect(slugify('Kurs für Erwachsene')).toBe('kurs-fuer-erwachsene');
    expect(slugify('  Über uns! ')).toBe('ueber-uns');
    expect(slugify('Straße')).toBe('strasse');
  });
  it('uniqueSlug', () => {
    const t = [page('x', 'vorstand'), page('y', 'vorstand-2')];
    expect(uniqueSlug(t, 'vorstand')).toBe('vorstand-3');
    expect(uniqueSlug(t, 'neu')).toBe('neu');
    expect(uniqueSlug([page('x', 'vorstand')], 'vorstand')).toBe('vorstand-2');
  });
});

describe('newNodeId', () => {
  it('newNodeId is 12 chars and varies', () => {
    expect(newNodeId()).toMatch(/^[a-z0-9]{12}$/);
    expect(newNodeId()).not.toBe(newNodeId());
  });
});

describe('setNodeHidden', () => {
  it('sets hidden without touching siblings or the input', () => {
    const t = tree();
    const r = setNodeHidden(t, 'b', true);
    expect(findNode(r, 'b')?.hidden).toBe(true);
    expect(findNode(r, 'a')).toBe(findNode(t, 'a'));
    expect(findNode(t, 'b')?.hidden).toBeUndefined();
  });
  it('clears hidden by removing the key', () => {
    const r = setNodeHidden(setNodeHidden(tree(), 'c', true), 'c', false);
    expect(findNode(r, 'c')).toEqual(page('c', 'c'));
    expect('hidden' in (findNode(r, 'c') as object)).toBe(false);
  });
});

describe('webParentOptions', () => {
  it('lists the top level first, then every menu with its path', () => {
    expect(webParentOptions(tree(), 'Oberste Ebene')).toEqual([
      { id: '', path: 'Oberste Ebene' },
      { id: 'm1', path: 'm1' },
      { id: 'm2', path: 'm1 › m2' },
      { id: 'm3', path: 'm3' },
    ]);
  });

  it('skips archived menus and what lies below them', () => {
    const nav = [{ ...menu('m1', [menu('m2')]), isArchived: true }, menu('m3')];
    expect(webParentOptions(nav, 'Top').map((o) => o.id)).toEqual(['', 'm3']);
  });
});

describe('slugForSite', () => {
  it('derives a slug unique against nav and footer', () => {
    const site = { ...new WebsiteModel('scs'), nav: [page('a', 'vorstand')], footer: [page('f', 'vorstand-2')] };
    expect(slugForSite(site, 'Vorstand')).toBe('vorstand-3');
    expect(slugForSite(site, 'Über uns')).toBe('ueber-uns');
  });

  it('falls back to «seite» for a name without letters', () => {
    expect(slugForSite(new WebsiteModel('scs'), '!!!')).toBe('seite');
  });
});
