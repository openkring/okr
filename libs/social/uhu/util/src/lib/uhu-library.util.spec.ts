import { describe, expect, it } from 'vitest';
import { UhuHelperModel, UhuLibraryEntryModel } from '@okr/shared-models';
import { canSubmitEntry, normalizeLibraryEntry, uhuEntryStatus, uhuEntryStatusLabel, UhuEntryStatusLabels, clampSectionMax, getUhuLibraryEntryPath, entryAverage, filterEntries, isEntryStale, kringMinor, selectSectionEntries, sortEntries, UHU_LIBRARY_SECTION_MAX_DEFAULT, UHU_LIBRARY_SECTION_MAX_LIMIT, uhuEntryFingerprint } from './uhu-library.util';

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

describe('canSubmitEntry', () => {
  it('needs a 1LS profile that is not archived', () => {
    expect(canSubmitEntry(undefined)).toBe(false);
    expect(canSubmitEntry(Object.assign(new UhuHelperModel(), { level: '1ls', isArchived: false }))).toBe(true);
    expect(canSubmitEntry(Object.assign(new UhuHelperModel(), { level: '1ls', isArchived: true }))).toBe(false);
  });
});

describe('clampSectionMax', () => {
  it('keeps a whole number in range', () => {
    expect(clampSectionMax(6)).toBe(6);
    expect(clampSectionMax(1)).toBe(1);
    expect(clampSectionMax('12')).toBe(12);
  });
  it('rounds down and caps at the limit', () => {
    expect(clampSectionMax(3.7)).toBe(3);
    expect(clampSectionMax(1000)).toBe(UHU_LIBRARY_SECTION_MAX_LIMIT);
  });
  it('falls back to the default for anything unusable', () => {
    for (const v of [0, -3, 0.5, NaN, Infinity, undefined, null, '', 'abc']) {
      expect(clampSectionMax(v), String(v)).toBe(UHU_LIBRARY_SECTION_MAX_DEFAULT);
    }
  });
});

describe('selectSectionEntries', () => {
  const a = entry({ okey: 'a', topicKeys: ['cms'], publishedAt: '20261201', ratingCount: 3, ratingSum: 9 });
  const b = entry({ okey: 'b', topicKeys: ['chat', 'website'], publishedAt: '20261203', ratingCount: 3, ratingSum: 15 });
  const c = entry({ okey: 'c', topicKeys: ['website'], publishedAt: '20261202', ratingCount: 0, ratingSum: 0 });
  const all = [a, b, c];

  it('shows every topic when none is configured, newest first', () => {
    expect(selectSectionEntries(all, { topicKeys: [], sort: 'newest', max: 6 }).map((e) => e.okey)).toEqual(['b', 'c', 'a']);
  });
  it('keeps an entry of any configured topic', () => {
    expect(selectSectionEntries(all, { topicKeys: ['website', 'cms'], sort: 'newest', max: 6 }).map((e) => e.okey)).toEqual(['b', 'c', 'a']);
    expect(selectSectionEntries(all, { topicKeys: ['chat'], sort: 'newest', max: 6 }).map((e) => e.okey)).toEqual(['b']);
  });
  it('sorts by the best average, without an average last', () => {
    expect(selectSectionEntries(all, { sort: 'best', max: 6 }).map((e) => e.okey)).toEqual(['b', 'a', 'c']);
  });
  it('cuts at max, and at the default for an unusable max', () => {
    expect(selectSectionEntries(all, { max: 2 }).map((e) => e.okey)).toEqual(['b', 'c']);
    const many = Array.from({ length: 10 }, (_, i) => entry({ okey: `e${i}`, topicKeys: ['cms'], publishedAt: `2026120${i}` }));
    expect(selectSectionEntries(many, { max: 0 })).toHaveLength(UHU_LIBRARY_SECTION_MAX_DEFAULT);
  });
  it('tolerates an entry without topics and does not change the input', () => {
    const bare = entry({ okey: 'x', publishedAt: '20261204' });
    (bare as { topicKeys?: string[] }).topicKeys = undefined;
    const input = [a, bare];
    expect(selectSectionEntries(input, { topicKeys: ['cms'] }).map((e) => e.okey)).toEqual(['a']);
    expect(input.map((e) => e.okey)).toEqual(['a', 'x']);
  });
});

describe('getUhuLibraryEntryPath', () => {
  it('is the entry page under the library route', () => {
    expect(getUhuLibraryEntryPath('e1')).toBe('/private/uhu/library/e1');
  });
});

describe('uhuEntryStatus', () => {
  it('maps the state; a draft with a note is rejected', () => {
    expect(uhuEntryStatus({ state: 'draft', reviewNote: '' })).toBe('draft');
    expect(uhuEntryStatus({ state: 'draft', reviewNote: 'Bitte Titel ändern' })).toBe('rejected');
    expect(uhuEntryStatus({ state: 'review', reviewNote: '' })).toBe('review');
    expect(uhuEntryStatus({ state: 'published', reviewNote: '' })).toBe('published');
    expect(uhuEntryStatus({ state: 'hidden', reviewNote: 'x' })).toBe('hidden');
  });
  it('treats a missing or blank note as a plain draft', () => {
    expect(uhuEntryStatus({ state: 'draft', reviewNote: undefined as unknown as string })).toBe('draft');
    expect(uhuEntryStatus({ state: 'draft', reviewNote: '  ' })).toBe('draft');
  });
});

describe('uhuEntryStatusLabel', () => {
  const labels = {
    entry_in_review: () => 'Wird geprüft',
    entry_rejected: () => 'Zurückgegeben',
    entry_state_published: () => 'Veröffentlicht',
    entry_state_hidden: () => 'Ausgeblendet',
    entry_state_draft: () => 'Entwurf',
  } as unknown as UhuEntryStatusLabels;
  it('labels each status', () => {
    expect(uhuEntryStatusLabel(labels, { state: 'draft', reviewNote: '' })).toBe('Entwurf');
    expect(uhuEntryStatusLabel(labels, { state: 'draft', reviewNote: 'Bitte kürzen' })).toBe('Zurückgegeben');
    expect(uhuEntryStatusLabel(labels, { state: 'review', reviewNote: '' })).toBe('Wird geprüft');
    expect(uhuEntryStatusLabel(labels, { state: 'published', reviewNote: '' })).toBe('Veröffentlicht');
    expect(uhuEntryStatusLabel(labels, { state: 'hidden', reviewNote: '' })).toBe('Ausgeblendet');
  });
});

describe('normalizeLibraryEntry', () => {
  it('coalesces fields a legacy doc lacks', () => {
    const e = normalizeLibraryEntry({ okey: 'e1', state: 'review' } as UhuLibraryEntryModel);
    expect(e.topicKeys).toEqual([]);
    expect(e.reviewNote).toBe('');
    expect(e.ratingCount).toBe(0);
    expect(e.state).toBe('review');
  });
});

describe('uhuEntryFingerprint (spec 1.188 Q2: approve only what the moderator read)', () => {
  const base = { kind: 'guide' as const, title: 'Rudern', summary: 'Kurz', body: '<p>Text</p>', topicKeys: ['t1'] };

  it('is a stable 64-character hex digest, the same for missing fields and their defaults', async () => {
    const fp = await uhuEntryFingerprint(base);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(await uhuEntryFingerprint({ ...base })).toBe(fp);
    expect(await uhuEntryFingerprint({ ...base, videoUrl: '', language: 'de', allowKringReuse: false })).toBe(fp);
  });

  it('changes with any reviewed field', async () => {
    const fp = await uhuEntryFingerprint(base);
    for (const change of [{ title: 'X' }, { summary: 'X' }, { body: '<p>X</p>' }, { videoUrl: 'https://x' },
      { videoDocumentKey: 'd' }, { topicKeys: ['t2'] }, { language: 'fr' }, { tags: 'a' }, { authorName: 'B' },
      { allowKringReuse: true }, { kind: 'video' as const }]) {
      expect(await uhuEntryFingerprint({ ...base, ...change })).not.toBe(fp);
    }
  });

  it('fingerprint changes with a new video path', async () => {
    const a = { ...base, kind: 'video' as const, videoDocumentKey: 'uhu/library/e1/11111111-1111-1111-1111-111111111111.mp4' };
    const b = { ...a, videoDocumentKey: 'uhu/library/e1/22222222-2222-2222-2222-222222222222.mp4' };
    expect(await uhuEntryFingerprint(a)).not.toBe(await uhuEntryFingerprint(b));
  });

  it('ignores state, counters and stamps', async () => {
    const fp = await uhuEntryFingerprint(base);
    expect(await uhuEntryFingerprint({ ...base, ...({ state: 'published', ratingCount: 3, updatedAt: '20261205120000' } as object) })).toBe(fp);
  });
});
