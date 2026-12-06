import { describe, expect, it } from 'vitest';

import { PageModel } from '@okr/shared-models';

import { newAppMenuEntry, newWebPageNode } from './page-placement.util';

const page = (isPrivate: boolean): PageModel => ({ ...new PageModel('scs'), name: 'vorstand', isPrivate });

describe('newAppMenuEntry', () => {
  it('links a private page under /private for registered users', () => {
    const entry = newAppMenuEntry('p1', page(true), 'Vorstand', 'scs');
    expect(entry.name).toBe('p1');
    expect(entry.action).toBe('navigate');
    expect(entry.url).toBe('/private/p1');
    expect(entry.roleNeeded).toBe('registered');
  });

  it('links a public page under /public for everyone', () => {
    const entry = newAppMenuEntry('p1', page(false), 'Vorstand', 'scs');
    expect(entry.url).toBe('/public/p1');
    expect(entry.roleNeeded).toBe('public');
  });

  it('creates the entry deactivated, with the label, the document icon and the tenant', () => {
    const entry = newAppMenuEntry('p1', page(true), 'Vorstand', 'scs');
    expect(entry.isDisabled).toBe(true);
    expect(entry.icon).toBe('document');
    expect(entry.label).toBe('Vorstand');
    expect(entry.tenants).toEqual(['scs']);
    expect(entry.okey).toBe('');
  });
});

describe('newWebPageNode', () => {
  it('creates a hidden page node with a fresh id', () => {
    const node = newWebPageNode('p1', 'Vorstand', 'vorstand');
    expect(node).toMatchObject({ type: 'page', pageKey: 'p1', label: 'Vorstand', slug: 'vorstand', hidden: true });
    expect(node.id).toMatch(/^[a-z0-9]{12}$/);
    expect(newWebPageNode('p1', 'a', 'a').id).not.toBe(node.id);
  });
});
