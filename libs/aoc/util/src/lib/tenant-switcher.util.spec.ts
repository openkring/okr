import { describe, it, expect } from 'vitest';
import {
  FIREBASE_HOSTING_SUFFIX,
  resolveTenantAppUrl,
  buildSwitcherEntries,
  chooserBadgeFor,
  TenantConfigMeta,
} from './tenant-switcher.util';

describe('resolveTenantAppUrl', () => {
  it('derives the convention hosting URL when no domain is given', () => {
    expect(resolveTenantAppUrl('scs')).toBe(`https://scs-app-${FIREBASE_HOSTING_SUFFIX}.web.app`);
  });

  it('uses a bare custom domain with an https:// prefix', () => {
    expect(resolveTenantAppUrl('acme', 'acme.example.com')).toBe('https://acme.example.com');
  });

  it('leaves an already-qualified custom domain untouched', () => {
    expect(resolveTenantAppUrl('acme', 'https://acme.example.com')).toBe('https://acme.example.com');
  });

  it('falls back to the convention URL for an empty/whitespace domain', () => {
    expect(resolveTenantAppUrl('scs', '   ')).toBe(`https://scs-app-${FIREBASE_HOSTING_SUFFIX}.web.app`);
  });
});

describe('buildSwitcherEntries', () => {
  const configs = new Map<string, TenantConfigMeta>([
    ['scs', { appName: 'Seeclub Stäfa', logoUrl: 'tenant/scs/logo/scs-logo.svg' }],
    ['acme', { appName: 'Acme', logoUrl: 'tenant/acme/logo/acme-logo.svg', appDomain: 'acme.example.com' }],
  ]);

  it('marks the current tenant and lists it first', () => {
    const entries = buildSwitcherEntries(['acme', 'scs'], 'scs', configs);
    expect(entries.map((e) => e.tenantId)).toEqual(['scs', 'acme']);
    expect(entries[0].isCurrent).toBe(true);
    expect(entries[1].isCurrent).toBe(false);
  });

  it('resolves label, logo and url from config (custom domain honoured)', () => {
    const entries = buildSwitcherEntries(['acme'], 'scs', configs);
    expect(entries[0]).toMatchObject({
      tenantId: 'acme',
      label: 'Acme',
      logoUrl: 'tenant/acme/logo/acme-logo.svg',
      url: 'https://acme.example.com',
      isCurrent: false,
    });
  });

  it('falls back to tenantId label and empty logo when config is missing', () => {
    const entries = buildSwitcherEntries(['ghost'], 'scs', configs);
    expect(entries[0]).toMatchObject({
      tenantId: 'ghost',
      label: 'ghost',
      logoUrl: '',
      url: `https://ghost-app-${FIREBASE_HOSTING_SUFFIX}.web.app`,
    });
  });

  it('dedupes tenant ids and drops empties', () => {
    const entries = buildSwitcherEntries(['scs', 'scs', ''], 'scs', configs);
    expect(entries).toHaveLength(1);
    expect(entries[0].tenantId).toBe('scs');
  });

  it('sorts non-current entries alphabetically by label', () => {
    const cfg = new Map<string, TenantConfigMeta>([
      ['b', { appName: 'Beta' }],
      ['a', { appName: 'Alpha' }],
    ]);
    const entries = buildSwitcherEntries(['b', 'a'], 'x', cfg);
    expect(entries.map((e) => e.label)).toEqual(['Alpha', 'Beta']);
  });
});

describe('switcher and chooser badges (portal)', () => {
  it('adds a positive badge per tenant and none at 0', () => {
    const entries = buildSwitcherEntries(['a', 'b', 'c'], 'a', new Map(), { a: 2, b: 0, c: 5 });
    expect(entries.find((e) => e.tenantId === 'a')?.badge).toBe(2);
    expect(entries.find((e) => e.tenantId === 'b')?.badge).toBeUndefined();
    expect(entries.find((e) => e.tenantId === 'c')?.badge).toBe(5);
  });

  it('keeps entries without badges when none are given', () => {
    expect(buildSwitcherEntries(['a'], 'a', new Map())[0].badge).toBeUndefined();
  });

  it('chooserBadgeFor prefers the live total, then the device sync, then the login count', () => {
    expect(chooserBadgeFor('a', 'a', 3, { a: 9 }, { a: 7 })).toBe(3);
    expect(chooserBadgeFor('b', 'a', 3, { b: 4 }, { b: 7 })).toBe(4);
    expect(chooserBadgeFor('b', 'a', 3, { b: null }, { b: 7 })).toBe(7);
    expect(chooserBadgeFor('c', 'a', 3, {}, {})).toBeUndefined();
    expect(chooserBadgeFor('a', 'a', 0, {}, { a: 2 })).toBeUndefined();
    expect(chooserBadgeFor('a', 'a', undefined, {}, {})).toBeUndefined();
  });
});
