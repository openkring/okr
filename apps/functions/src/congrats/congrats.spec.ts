import { describe, expect, it } from 'vitest';

import { congratsFolder, isCongratsOwner, mayReadCongrats, mayUploadCongrats, MAX_CONGRATS_FILE_BYTES, parseCongratsUpload } from './access';
import { congratsDue, runCongratsDelivery } from './delivery';

const author = { uid: 'uAuthor', personKey: 'pAuthor', tenants: ['t1'] };
const recipient = { uid: 'uRec', personKey: 'pRec', tenants: ['t1'] };
const friend = { uid: 'uFriend', personKey: 'pFriend', tenants: ['t1'] };
const nobody = { uid: 'uX', personKey: '', tenants: [] };
const card = { authorUid: 'uAuthor', recipientKey: 'pRec', delivered: false, sharedWith: [], sharedTenant: '', tenants: ['t1'], date: '20270102' };
const delivered = { ...card, delivered: true };

describe('access to a card', () => {
  it('belongs to the author alone before delivery', () => {
    expect([author, recipient, friend, nobody].map(c => mayReadCongrats(card, c))).toEqual([true, false, false, false]);
    expect(mayUploadCongrats(card, author)).toBe(true);
  });
  it('belongs to the recipient after delivery', () => {
    expect([author, recipient, friend, nobody].map(c => mayReadCongrats(delivered, c))).toEqual([true, true, false, false]);
    expect(isCongratsOwner(delivered, recipient)).toBe(true);
    expect(mayUploadCongrats(delivered, author)).toBe(false);
  });
  it('opens for whom the recipient chose', () => {
    expect(mayReadCongrats({ ...delivered, sharedWith: ['pFriend'] }, friend)).toBe(true);
    expect(mayReadCongrats({ ...delivered, sharedTenant: 't1' }, friend)).toBe(true);
    expect(mayReadCongrats({ ...delivered, sharedTenant: 't2' }, friend)).toBe(false);
  });
  it('ignores sharing on a card that is not delivered', () =>
    expect(mayReadCongrats({ ...card, sharedWith: ['pFriend'], sharedTenant: 't1' }, friend)).toBe(false));
  it('never matches an empty person key', () =>
    expect(mayReadCongrats({ ...delivered, recipientKey: '', sharedWith: [''] }, nobody)).toBe(false));
});

describe('parseCongratsUpload', () => {
  const data = Buffer.from('<p>hi</p>').toString('base64');
  it('accepts an animation', () => expect(parseCongratsUpload('text/html', data)).toMatchObject({ extension: 'html', fileType: 'text/html' }));
  it('refuses other types', () => {
    expect(parseCongratsUpload('application/pdf', data)).toBe('unsupported file type');
    expect(parseCongratsUpload('constructor', data)).toBe('unsupported file type');
  });
  it('refuses empty and oversized content', () => {
    expect(parseCongratsUpload('text/html', '')).toBe('no content');
    expect(parseCongratsUpload('text/html', 'A'.repeat(MAX_CONGRATS_FILE_BYTES * 2))).toBe('file too large');
  });
  it('keeps each card in its own folder', () => expect(congratsFolder('t1', 'k')).toBe('tenant/t1/congrats/k/'));
});

describe('congratsDue', () => {
  it('waits until the date', () => expect(congratsDue(card, ['t1'], '20270101')).toBe('wait'));
  it('delivers on the date and after it', () => {
    expect(congratsDue(card, ['t1'], '20270102')).toBe('deliver');
    expect(congratsDue(card, ['t1'], '20270105')).toBe('deliver');
  });
  it('refuses a recipient outside the author\'s app', () => expect(congratsDue(card, ['t2'], '20270102')).toBe('refuse'));
  it('deletes the card of a person who is gone', () => expect(congratsDue(card, undefined, '20270102')).toBe('delete'));
  it('never delivers a card without a valid date', () => expect(congratsDue({ ...card, date: '' }, ['t1'], '20270102')).toBe('wait'));
});

describe('runCongratsDelivery', () => {
  it('delivers at midnight in Zurich, under the real name of the author, and goes on after a failure', async () => {
    const updates: unknown[] = [];
    const docOf = (id: string, fails = false) => ({
      id, updateTime: 't', data: () => ({ ...card, authorKey: 'pAuthor', authorName: 'Somebody Else' }),
      ref: { update: async (change: unknown) => { if (fails) throw new Error('changed'); updates.push([id, change]); }, delete: async () => undefined },
    });
    const db = {
      collection: (name: string) => name === 'congrats'
        ? { where: () => ({ get: async () => ({ docs: [docOf('a', true), docOf('b')] }) }) }
        : { doc: () => ({ get: async () => ({ exists: true, get: (field: string) => ({ tenants: ['t1'], firstName: 'Ann', lastName: 'Author' })[field] }) }) },
    } as never;
    await runCongratsDelivery(new Date('2027-01-01T22:30:00Z'), db); // 23:30 on 1 January
    expect(updates).toEqual([]);
    await runCongratsDelivery(new Date('2027-01-01T23:00:00Z'), db); // 00:00 on 2 January
    expect(updates).toEqual([['b', { delivered: true, authorName: 'Ann Author' }]]);
  });
});
