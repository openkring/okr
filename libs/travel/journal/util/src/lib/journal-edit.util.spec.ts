import { describe, expect, it } from 'vitest';
import type { AvatarInfo } from '@okr/shared-models';
import { authorsWithout, journalFormOf, journalPatch, removableAuthorKeys } from './journal-edit.util';
import { JournalWriteRefused } from './journal-identity.util';
import { formatHlc } from './journal-hlc.util';
import { materialize } from './journal-merge.util';
import { JournalView, journalsOf } from './journal-view.util';

const view: JournalView = {
  key: 'j1', title: 'Island', subTitle: 'Sommer', startDate: '', endDate: '', coverImageKey: 'img1', coverLabel: 'Cover', lastPageLabel: '', plan: [],
  footerKey: '', guestPageUrls: [], showAlbum: false,
};
const author = (key: string): AvatarInfo => ({ key, name1: key, name2: '', modelType: 'person', type: '', subType: '', label: key });

describe('journalPatch', () => {
  it('is empty when nothing changed', () => {
    expect(journalPatch(journalFormOf(view), view)).toEqual({});
  });
  it('trims values and ignores whitespace-only changes', () => {
    expect(journalPatch({ ...journalFormOf(view), title: '  Island  ' }, view)).toEqual({});
    expect(journalPatch({ ...journalFormOf(view), lastPageLabel: '  © 2027  ' }, view)).toEqual({ lastPageLabel: '© 2027' });
  });
  it('returns only the changed keys, including a cleared cover', () => {
    expect(journalPatch({ ...journalFormOf(view), title: 'Norwegen', coverImageKey: '' }, view)).toEqual({ title: 'Norwegen', coverImageKey: '' });
  });
});

describe('journal settings', () => {
  const A = '/private/a/c-contentpage';
  const B = '/private/b/c-contentpage';
  const set: JournalView = { ...view, footerKey: 'f1', guestPageUrls: [A, B], showAlbum: true };

  it('reads a record without the fields as none', () => {
    const state = materialize([{
      id: 'r1', journalKey: 'j1', deviceId: 'dev-a', seq: 1, hlc: formatHlc({ wall: 1, counter: 0, deviceId: 'dev-a' }), authorKey: 'me',
      entity: 'journal', entityKey: 'j1', op: 'create', fields: { title: 'A' },
    }]);
    expect(journalFormOf(journalsOf(state)[0])).toMatchObject({ footerKey: '', guestPageUrls: [], showAlbum: false });
  });
  it('is empty when nothing changed', () => {
    expect(journalPatch(journalFormOf(set), set)).toEqual({});
    expect(journalPatch({ ...journalFormOf(set), guestPageUrls: [A, B] }, set)).toEqual({});
  });
  it('sees a new order of pages', () => {
    expect(journalPatch({ ...journalFormOf(set), guestPageUrls: [B, A] }, set)).toEqual({ guestPageUrls: [B, A] });
  });
  it('sees the toggle switched on', () => {
    expect(journalPatch({ ...journalFormOf(view), showAlbum: true }, view)).toEqual({ showAlbum: true });
  });
  it('writes the empty values of a removed page and footer', () => {
    expect(journalPatch({ ...journalFormOf(set), guestPageUrls: [] }, set)).toEqual({ guestPageUrls: [] });
    expect(journalPatch({ ...journalFormOf(set), footerKey: '' }, set)).toEqual({ footerKey: '' });
  });
});

describe('removableAuthorKeys', () => {
  it('excludes the owner and the caller', () => {
    expect(removableAuthorKeys([author('o'), author('me'), author('x'), author('y')], 'o', 'me')).toEqual(['x', 'y']);
  });
});

describe('authorsWithout', () => {
  const authors = [author('o'), author('me'), author('x')];
  it('removes the person from both lists, keeping the owner', () => {
    expect(authorsWithout(authors, ['o', 'me', 'x'], 'o', 'x', 'me')).toEqual({ authors: [author('o'), author('me')], authorKeys: ['o', 'me'] });
  });
  it('refuses the owner and the caller', () => {
    expect(() => authorsWithout(authors, ['o', 'me', 'x'], 'o', 'o', 'me')).toThrow(JournalWriteRefused);
    expect(() => authorsWithout(authors, ['o', 'me', 'x'], 'o', 'me', 'me')).toThrow(JournalWriteRefused);
  });
});
