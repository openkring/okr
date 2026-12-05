import { describe, expect, it } from 'vitest';
import { UhuLibraryEntryModel } from '@okr/shared-models';
import { digestWindowStart, selectDigestEntries, toggleFollowTopic, uhuDigestMessage } from './uhu-digest.util';

const entry = (over: Partial<UhuLibraryEntryModel>) =>
  Object.assign(new UhuLibraryEntryModel(), { state: 'published', topicKeys: ['t1'], authorPersonKey: 'a', publishedAt: '20261201100000' }, over);

describe('selectDigestEntries', () => {
  it('drops drafts, archived, foreign topics and own entries, newest first', () => {
    const list = [
      entry({ okey: 'old', publishedAt: '20261201100000' }),
      entry({ okey: 'new', publishedAt: '20261204100000' }),
      entry({ okey: 'draft', state: 'draft' }),
      entry({ okey: 'arch', isArchived: true }),
      entry({ okey: 'topic', topicKeys: ['t9'] }),
      entry({ okey: 'own', authorPersonKey: 'me' }),
    ];
    expect(selectDigestEntries(list, ['t1'], 'me').map((e) => e.okey)).toEqual(['new', 'old']);
  });
});

describe('uhuDigestMessage', () => {
  it('words one, three and many titles', () => {
    expect(uhuDigestMessage(['A'])).toEqual({ title: 'Neu in der UHU-Bibliothek', body: '«A» ist neu in einem Thema, dem du folgst.' });
    expect(uhuDigestMessage(['A', 'B', 'C']).body).toBe('3 neue Beiträge in Themen, denen du folgst: «A», «B», «C»');
    expect(uhuDigestMessage(['A', 'B', 'C', 'D', 'E']).body).toBe('5 neue Beiträge in Themen, denen du folgst: «A», «B», «C» und weitere');
  });
});

describe('toggleFollowTopic', () => {
  it('adds sorted and removes', () => {
    expect(toggleFollowTopic(['b'], 'a')).toEqual(['a', 'b']);
    expect(toggleFollowTopic(['a'], 'a')).toEqual([]);
  });
});

describe('digestWindowStart', () => {
  it('is seven days before, on the Zurich wall clock', () => {
    expect(digestWindowStart(new Date('2026-12-07T06:00:00Z'))).toBe('20261130070000');
  });
});
