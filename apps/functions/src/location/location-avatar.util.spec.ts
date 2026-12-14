import { describe, expect, it } from 'vitest';

import {
  buildCatalog, parseLocationText, planLocationAvatar, resolveLocationAvatarPath,
} from './location-avatar.util';

const FILES = [
  'general/kantone/zh.svg', 'general/kantone/lu.svg', 'general/kantone/ag.svg', 'general/kantone/sg.svg', 'general/kantone/be.svg',
  'general/deutschland_bundeslaender/bayern.svg', 'general/deutschland_bundeslaender/berlin.svg',
  'general/laender/schweiz.svg', 'general/laender/deutschland.svg', 'general/laender/finnland.svg',
  'general/laender/uk.svg', 'general/laender/oesterreich.svg',
];

const catalog = buildCatalog(FILES);
const resolve = (name: string, address = '') => resolveLocationAvatarPath({ name, address }, catalog);

describe('parseLocationText', () => {
  it('reads street, PLZ, place and country', () => {
    expect(parseLocationText('Seestrasse 214, 8713 Stäfa, Switzerland'))
      .toEqual({ country: 'schweiz', plz: '8713', city: 'Stäfa' });
  });
  it('reads a trailing canton code', () => {
    expect(parseLocationText('Buchs SG')).toEqual({ city: 'Buchs', canton: 'sg' });
  });
});

describe('resolveLocationAvatarPath — canton / Bundesland', () => {
  it('a Swiss place without a canton code → country', () => {
    expect(resolve('Buchs, Switzerland')).toBe('general/laender/schweiz.svg');
  });
  it('a canton code tells the canton', () => {
    expect(resolve('Buchs SG')).toBe('general/kantone/sg.svg');
  });
  it('unknown Gemeinde with a canton code → canton', () => {
    expect(resolve('Hintertupfingen ZH')).toBe('general/kantone/zh.svg');
  });
  it('a canton capital without its own Wappen → its canton', () => {
    expect(resolve('Luzern, Switzerland')).toBe('general/kantone/lu.svg');
    expect(resolve('Lucerne, Switzerland')).toBe('general/kantone/lu.svg');
  });
  it('a Bundesland in the address', () => {
    expect(resolve('Munich, Bavaria, Germany')).toBe('general/deutschland_bundeslaender/bayern.svg');
  });
  it('a city state', () => {
    expect(resolve('Berlin, Germany')).toBe('general/deutschland_bundeslaender/berlin.svg');
  });
});

describe('resolveLocationAvatarPath — country / nothing', () => {
  it('unknown Swiss place → Swiss flag', () => {
    expect(resolve('Adelboden, Switzerland')).toBe('general/laender/schweiz.svg');
  });
  it('German place without Bundesland → German flag', () => {
    expect(resolve('x', 'Marienplatz 1, 80331 München, Germany')).toBe('general/laender/deutschland.svg');
  });
  it('English country names', () => {
    expect(resolve('Äkäslompolo, Finland')).toBe('general/laender/finnland.svg');
    expect(resolve('Alnwick, United Kingdom')).toBe('general/laender/uk.svg');
  });
  it('German country names', () => {
    expect(resolve('Wien, Österreich')).toBe('general/laender/oesterreich.svg');
  });
  it('a foreign place never gets a Swiss coat of arms', () => {
    expect(resolve('Aarau, Finland')).toBe('general/laender/finnland.svg');
  });
  it('a country without a flag file → nothing', () => {
    expect(resolve('Paris, France')).toBeUndefined();
  });
  it('free text → nothing', () => {
    expect(resolve('Andere Strecke')).toBeUndefined();
  });
  it('the most specific of name and address wins', () => {
    expect(resolve('Hintertupfingen ZH', 'Seestrasse 5, Switzerland')).toBe('general/kantone/zh.svg');
  });
});

describe('planLocationAvatar', () => {
  const loc = { name: 'Hintertupfingen ZH' };
  const zh = 'general/kantone/zh.svg';
  const naters = 'general/wikimedia/Q68741.svg';
  it('creates a missing avatar', () => {
    expect(planLocationAvatar(loc, undefined, catalog)).toEqual({ kind: 'set', storagePath: zh });
  });
  it('leaves an up-to-date avatar alone', () => {
    expect(planLocationAvatar(loc, { storagePath: zh }, catalog)).toEqual({ kind: 'skip' });
  });
  it('never replaces a hand-uploaded picture', () => {
    expect(planLocationAvatar(loc, { storagePath: 'tenant/bka/location/x/avatar/a.jpg' }, catalog)).toEqual({ kind: 'skip' });
  });
  it('updates a generated avatar that no longer fits', () => {
    expect(planLocationAvatar(loc, { storagePath: 'general/laender/schweiz.svg' }, catalog)).toEqual({ kind: 'set', storagePath: zh });
  });
  it('removes a generated avatar when the location is deleted or no longer resolves', () => {
    expect(planLocationAvatar(undefined, { storagePath: zh }, catalog)).toEqual({ kind: 'delete' });
    expect(planLocationAvatar({ name: 'Andere Strecke' }, { storagePath: zh }, catalog)).toEqual({ kind: 'delete' });
  });
  it('a hut with a parent takes the parent\'s avatar', () => {
    const hut = { name: 'Belalp-Hütte', parentKey: 'ch-6007' };
    expect(planLocationAvatar(hut, undefined, catalog, naters)).toEqual({ kind: 'set', storagePath: naters });
    expect(planLocationAvatar(hut, { storagePath: naters }, catalog, naters)).toEqual({ kind: 'skip' });
  });
  it('the parent\'s avatar beats the canton fallback', () => {
    expect(planLocationAvatar({ ...loc, parentKey: 'ch-6007' }, { storagePath: zh }, catalog, naters)).toEqual({ kind: 'set', storagePath: naters });
  });
  it('a parent without an avatar, or no parentKey, falls back to the canton / Bundesland / country', () => {
    expect(planLocationAvatar({ ...loc, parentKey: 'ch-6007' }, undefined, catalog, undefined)).toEqual({ kind: 'set', storagePath: zh });
    expect(planLocationAvatar(loc, undefined, catalog, naters)).toEqual({ kind: 'set', storagePath: zh });
    expect(planLocationAvatar({ name: 'Munich, Bavaria, Germany', parentKey: 'x' }, undefined, catalog))
      .toEqual({ kind: 'set', storagePath: 'general/deutschland_bundeslaender/bayern.svg' });
  });
  it('a hand-uploaded picture still beats the parent', () => {
    expect(planLocationAvatar({ ...loc, parentKey: 'ch-6007' }, { storagePath: 'tenant/bka/a.jpg' }, catalog, naters)).toEqual({ kind: 'skip' });
  });
});
