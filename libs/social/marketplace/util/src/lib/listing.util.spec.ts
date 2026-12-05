import { describe, expect, it } from 'vitest';

import { ListingModel, MarketplaceBoardModel } from '@okr/shared-models';

import { MARKETPLACE_I18N_KEYS, MarketplaceI18n } from './marketplace-i18n';
import { canContact, getAvailabilityLabel, getSenderName, getListingIndex, getPriceLabel, isBoardAdmin, normalizeListing, parsePriceInput } from './listing.util';
import de from '../i18n/de.json';

function resolve(): MarketplaceI18n {
  const out: Record<string, string> = {};
  for (const [name, key] of Object.entries(MARKETPLACE_I18N_KEYS)) {
    const path = key.replace('@social/marketplace/util.', '').split('.');
    let v: unknown = de;
    for (const p of path) v = (v as Record<string, unknown>)?.[p];
    out[name] = typeof v === 'string' ? v : `MISSING:${key}`;
  }
  return out as MarketplaceI18n;
}
const i18n = resolve();
const board = new MarketplaceBoardModel('scs');
board.okey = 'b1';
const mk = (p: Partial<ListingModel>) => Object.assign(new ListingModel('scs'), p);

describe('i18n de.json', () => {
  it('has a value for every key', () => {
    expect(Object.values(i18n).filter(v => v.startsWith('MISSING:'))).toEqual([]);
  });
});

describe('parsePriceInput', () => {
  it('parses to minor units', () => {
    expect(parsePriceInput('25')).toBe(2500);
    expect(parsePriceInput('25.50')).toBe(2550);
    expect(parsePriceInput('25,50')).toBe(2550);
    expect(parsePriceInput('25.5')).toBe(2550);
    expect(parsePriceInput("1'200")).toBe(120000);
  });
  it('rejects the rest', () => {
    expect(parsePriceInput('abc')).toBeUndefined();
    expect(parsePriceInput('-5')).toBeUndefined();
    expect(parsePriceInput('')).toBeUndefined();
    expect(parsePriceInput('1.234')).toBeUndefined();
  });
});

describe('normalizeListing', () => {
  it('forces free/0 for giveAway', () => {
    const r = normalizeListing({ offerKind: 'giveAway', priceKind: 'fixed', price: 240000 }, board);
    expect(r).toMatchObject({ priceKind: 'free', price: 0 });
  });
  it('forces free/0 for lend', () => {
    expect(normalizeListing({ offerKind: 'lend', priceKind: 'fixed', price: 500 }, board)).toMatchObject({ priceKind: 'free', price: 0 });
  });
  it('fills defaults and copies board data', () => {
    const r = normalizeListing({}, board);
    expect(r).toMatchObject({ commentCount: 0, links: [], imageKeys: [], visibility: board.visibility, boardKey: 'b1', resourceKey: '' });
    expect(r.tenants).toEqual(board.tenants);
  });
  it('clears pricePeriod unless rent; price 0 for onRequest', () => {
    expect(normalizeListing({ offerKind: 'sell', priceKind: 'fixed', price: 100, pricePeriod: 'day' }, board).pricePeriod).toBe('');
    expect(normalizeListing({ offerKind: 'rent', priceKind: 'fixed', price: 4000, pricePeriod: 'day' }, board).pricePeriod).toBe('day');
    expect(normalizeListing({ priceKind: 'onRequest', price: 99 }, board).price).toBe(0);
  });
});

describe('getPriceLabel', () => {
  it('labels', () => {
    expect(getPriceLabel(mk({ priceKind: 'free' }), i18n)).toBe('Gratis');
    expect(getPriceLabel(mk({ priceKind: 'negotiable', price: 2500 }), i18n)).toBe('CHF 25 · verhandelbar');
    expect(getPriceLabel(mk({ priceKind: 'fixed', price: 240000 }), i18n)).toBe('CHF 2400 · Festpreis');
    expect(getPriceLabel(mk({ priceKind: 'fixed', offerKind: 'rent', price: 4000, pricePeriod: 'day' }), i18n)).toBe('CHF 40 / Tag');
    expect(getPriceLabel(mk({ priceKind: 'onRequest' }), i18n)).toBe('Preis auf Anfrage');
    expect(getPriceLabel(mk({ priceKind: 'negotiable', price: 2550 }), i18n)).toBe('CHF 25.50 · verhandelbar');
  });
});

describe('getAvailabilityLabel', () => {
  it('labels', () => {
    expect(getAvailabilityLabel(mk({}), i18n)).toBe('ab sofort');
    expect(getAvailabilityLabel(mk({ availableUntil: '20261217' }), i18n)).toBe('bis 17.12.2026');
    expect(getAvailabilityLabel(mk({ availableFrom: '20270301', availableUntil: '20270305' }), i18n)).toBe('ab 1.3.2027 bis 5.3.2027');
    expect(getAvailabilityLabel(mk({ availableFrom: '20270301' }), i18n)).toBe('ab 1.3.2027');
  });
});

describe('canContact / isBoardAdmin / index', () => {
  it('canContact', () => {
    expect(canContact(mk({ state: 'open', authorKey: 'a' }), 'b')).toBe(true);
    expect(canContact(mk({ state: 'open', authorKey: 'a' }), 'a')).toBe(false);
    expect(canContact(mk({ state: 'reserved', authorKey: 'a' }), 'b')).toBe(false);
  });
  it('isBoardAdmin', () => {
    const t = Object.assign(new MarketplaceBoardModel('scs'), { owner: 'tenant.scs' });
    expect(isBoardAdmin(t, true, [])).toBe(true);
    expect(isBoardAdmin(t, false, ['btvz'])).toBe(false);
    const g = Object.assign(new MarketplaceBoardModel('scs'), { owner: 'group.btvz' });
    expect(isBoardAdmin(g, false, ['btvz'])).toBe(true);
    expect(isBoardAdmin(g, true, [])).toBe(false);
  });
  it('getListingIndex contains title, category and location', () => {
    const idx = getListingIndex(mk({ title: 'Skiff', categoryKey: 'boote', locationText: 'Männedorf' }));
    expect(idx).toContain('Skiff');
    expect(idx).toContain('boote');
    expect(idx).toContain('Männedorf');
  });
});

describe('getSenderName', () => {
  it('uses the person record', () => {
    expect(getSenderName({ firstName: 'Eva', lastName: 'Muster' }, 'Gelöschtes Mitglied')).toBe('Eva Muster');
  });
  it('falls back when the person is gone or has no name', () => {
    expect(getSenderName(undefined, 'Gelöschtes Mitglied')).toBe('Gelöschtes Mitglied');
    expect(getSenderName({ firstName: '', lastName: '' }, 'Gelöschtes Mitglied')).toBe('Gelöschtes Mitglied');
  });
});
