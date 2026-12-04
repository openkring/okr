import { describe, expect, it } from 'vitest';
import { UhuHelperModel, UhuLibraryEntryModel } from '@okr/shared-models';
import { canPublishEntry, entryAverage, filterEntries, isEntryStale, kringMinor, sortEntries } from './uhu-library.util';

function entry(over: Partial<UhuLibraryEntryModel>): UhuLibraryEntryModel {
  return Object.assign(new UhuLibraryEntryModel(), over);
}

describe('kringMinor', () => {
  it('returns major.minor', () => {
    expect(kringMinor('7.66.3')).toBe('7.66');
    expect(kringMinor('7.65')).toBe('7.65');
  });
  it('returns an empty string for anything unparsable', () => {
    expect(kringMinor('')).toBe('');
    expect(kringMinor('abc')).toBe('');
    expect(kringMinor('7')).toBe('');
  });
});

describe('isEntryStale', () => {
  it('is stale when more than 2 minor versions behind', () => {
    expect(isEntryStale('7.63', '7.66.0')).toBe(true);
    expect(isEntryStale('7.64', '7.66.0')).toBe(false);
    expect(isEntryStale('7.66', '7.66.0')).toBe(false);
  });
  it('is stale for another major', () => {
    expect(isEntryStale('6.99', '7.0.1')).toBe(true);
  });
  it('gives no warning for an unknown version', () => {
    expect(isEntryStale('', '7.66.0')).toBe(false);
    expect(isEntryStale('7.60', '')).toBe(false);
  });
});

describe('entryAverage', () => {
  it('is undefined below 3 ratings', () => {
    expect(entryAverage({ ratingCount: 2, ratingSum: 9 })).toBeUndefined();
  });
  it('averages from the third rating', () => {
    expect(entryAverage({ ratingCount: 3, ratingSum: 12 })).toBe(4);
  });
});

describe('filterEntries / sortEntries', () => {
  const a = entry({ okey: 'a', topicKeys: ['calendar'], language: 'de', kind: 'guide', title: 'Serie anlegen', summary: 'Termine', publishedAt: '20261101000000' });
  const b = entry({ okey: 'b', topicKeys: ['chat'], language: 'fr', kind: 'video', title: 'Chat', summary: 'Nachrichten', publishedAt: '20261102000000', ratingCount: 3, ratingSum: 15 });
  const c = entry({ okey: 'c', topicKeys: ['chat'], language: 'de', kind: 'video', title: 'Gruppen', summary: 'Chat Räume', publishedAt: '20261103000000', ratingCount: 3, ratingSum: 9 });
  const all = [a, b, c];

  it('filters by topic, language, kind and text', () => {
    expect(filterEntries(all, { topic: 'chat' }).map((e) => e.okey)).toEqual(['b', 'c']);
    expect(filterEntries(all, { language: 'de' }).map((e) => e.okey)).toEqual(['a', 'c']);
    expect(filterEntries(all, { kind: 'video' }).map((e) => e.okey)).toEqual(['b', 'c']);
    expect(filterEntries(all, { text: 'CHAT' }).map((e) => e.okey)).toEqual(['b', 'c']);
    expect(filterEntries(all, {})).toHaveLength(3);
  });
  it('sorts newest first', () => {
    expect(sortEntries(all, 'newest').map((e) => e.okey)).toEqual(['c', 'b', 'a']);
  });
  it('sorts best first, unrated last, ties by publishedAt desc', () => {
    expect(sortEntries(all, 'best').map((e) => e.okey)).toEqual(['b', 'c', 'a']);
    const d = entry({ okey: 'd', publishedAt: '20261110000000' });
    expect(sortEntries([a, d], 'best').map((e) => e.okey)).toEqual(['d', 'a']);
  });
  it('does not mutate its input', () => {
    sortEntries(all, 'newest');
    expect(all.map((e) => e.okey)).toEqual(['a', 'b', 'c']);
  });
});

describe('canPublishEntry', () => {
  it('needs a 1LS profile that is not archived', () => {
    expect(canPublishEntry(undefined)).toBe(false);
    expect(canPublishEntry(Object.assign(new UhuHelperModel(), { level: '1ls', isArchived: false }))).toBe(true);
    expect(canPublishEntry(Object.assign(new UhuHelperModel(), { level: '1ls', isArchived: true }))).toBe(false);
  });
});
