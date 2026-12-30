import { describe, expect, it } from 'vitest';

import { CongratsModel } from '@okr/shared-models';

import {
  congratsFileName, congratsFileType, isCongratsEditable, isCongratsOwner, MAX_CONGRATS_FILE_BYTES, mergeCongrats, nextGreeting, sharedTenantAfter,
} from './congrats.util';
import { congratsValidations } from './congrats.validations';

const card = (o: Partial<CongratsModel> = {}): CongratsModel => Object.assign(new CongratsModel('t1'), {
  okey: 'k', authorUid: 'u1', recipientKey: 'p1', recipientName: 'R', date: '20270102', title: 'T',
}, o);

describe('ownership', () => {
  it('passes from the author to the recipient at delivery', () => {
    expect(isCongratsEditable(card(), 'u1')).toBe(true);
    expect(isCongratsOwner(card(), 'p1')).toBe(false);
    expect(isCongratsEditable(card({ delivered: true }), 'u1')).toBe(false);
    expect(isCongratsOwner(card({ delivered: true }), 'p1')).toBe(true);
  });
  it('never matches an empty key', () => {
    expect(isCongratsOwner(card({ delivered: true, recipientKey: '' }), '')).toBe(false);
    expect(isCongratsEditable(card({ authorUid: '' }), '')).toBe(false);
  });
});

describe('lists', () => {
  it('merges by key, newest first', () => {
    const a = card({ okey: 'a', date: '20260101' });
    const b = card({ okey: 'b', date: '20270101' });
    expect(mergeCongrats([[a, b], [a]]).map(c => c.okey)).toEqual(['b', 'a']);
  });
  it('greets with the oldest unseen card', () => {
    const cards = [
      card({ okey: 'new', delivered: true, date: '20270102' }), card({ okey: 'old', delivered: true, date: '20270101' }),
      card({ okey: 'seen', delivered: true, date: '20260101', shownAt: '20260101080000' }), card({ okey: 'waiting', date: '20250101' }),
    ];
    expect(nextGreeting(cards, 't1', new Set(), '20270110')?.okey).toBe('old');
    expect(nextGreeting(cards, 't1', new Set(['old']), '20270110')?.okey).toBe('new');
    expect(nextGreeting(cards, 't1', new Set(['old', 'new']), '20270110')).toBeUndefined();
  });
  it('comes only from the app it was made in', () => {
    const cards = [card({ okey: 'here', delivered: true }), card({ okey: 'there', delivered: true, date: '20270101', tenants: ['t2'] })];
    expect(nextGreeting(cards, 't1', new Set(), '20270110')?.okey).toBe('here');
    expect(nextGreeting(cards, 't2', new Set(), '20270110')?.okey).toBe('there');
    expect(nextGreeting(cards, 't3', new Set(), '20270110')).toBeUndefined();
  });
});

describe('the last day of a greeting', () => {
  const greets = (showUntil: string | undefined) => !!nextGreeting([card({ delivered: true, showUntil })], 't1', new Set(), '20270110');
  it('ends after showUntil', () => expect([greets('20270109'), greets('20270110')]).toEqual([false, true]));
  it('never ends for a personal or older card', () => expect([greets(''), greets(undefined)]).toEqual([true, true]));
});

describe('sharedTenantAfter', () => {
  it('sets and clears the own app', () => {
    expect(sharedTenantAfter('', true, 't1')).toBe('t1');
    expect(sharedTenantAfter('t1', false, 't1')).toBe('');
  });
  it('keeps what was allowed in another app', () => expect(sharedTenantAfter('t2', false, 't1')).toBe('t2'));
});

describe('files', () => {
  it('accepts pictures and animations', () => {
    expect(congratsFileType({ name: 'a.png', type: 'image/png', size: 1 })).toBe('image/png');
    expect(congratsFileType({ name: 'a.HTML', type: '', size: 1 })).toBe('text/html');
  });
  it('refuses the rest', () => {
    expect(congratsFileType({ name: 'a.pdf', type: 'application/pdf', size: 1 })).toBe('');
    expect(congratsFileType({ name: 'a.png', type: 'image/png', size: 0 })).toBe('');
    expect(congratsFileType({ name: 'a.png', type: 'image/png', size: MAX_CONGRATS_FILE_BYTES + 1 })).toBe('');
  });
  it('names the shared file after the card', () => {
    expect(congratsFileName({ title: 'Für dich: 50/50 …' })).toBe('Für dich 5050.html');
    expect(congratsFileName({ title: '🎉' })).toBe('card.html');
  });
});

describe('congratsValidations', () => {
  const errors = (o: Partial<CongratsModel>) => Object.keys(congratsValidations(card(o), '', '').getErrors());
  it('accepts a complete card', () => {
    expect(errors({})).toEqual([]);
    expect(errors({ linkUrl: 'https://example.com/a?b=1' })).toEqual([]);
  });
  it('asks for recipient, title and date', () =>
    expect(errors({ recipientKey: '', title: '', date: '' }).sort()).toEqual(['date', 'recipientKey', 'title']));
  it('accepts web addresses only', () => {
    expect(errors({ linkUrl: 'javascript:alert(1)' })).toEqual(['linkUrl']);
    expect(errors({ linkUrl: '/private' })).toEqual(['linkUrl']);
  });
});
