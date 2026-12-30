import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';

import { CongratsTemplateModel } from '@okr/shared-models';

import { birthdayCardKey, birthdayDays, buildTemplateCard, runCongratsBirthdays } from './birthdays';
import { FakeStore } from './testing';

const state = vi.hoisted(() => ({ bucket: undefined as unknown }));
vi.mock('../_storage/private-bucket', () => ({ privateBucket: () => state.bucket }));

const template = (o: object = {}) => ({
  ...new CongratsTemplateModel('t1'), okey: 't1_birthday', isActive: true, senderName: 'Seeclub', title: '{anrede} {vorname}', lastRun: '20270109', ...o,
});
const now = new Date('2027-01-10T01:00:00Z');
const CARD = 'congrats/t1_birthday_p1_2027';

describe('birthdayDays', () => {
  it('starts with today', () => expect(birthdayDays('', '20270110')).toEqual(['20270110']));
  it('is done when today was processed', () => expect(birthdayDays('20270110', '20270110')).toEqual([]));
  it('catches up across the new year', () => expect(birthdayDays('20261230', '20270102')).toEqual(['20261231', '20270101', '20270102']));
  it('catches up seven days at most', () => {
    expect(birthdayDays('20261001', '20270110')).toHaveLength(7);
    expect(birthdayDays('20261001', '20270110')[0]).toBe('20270104');
  });
});

it('has one key per person and year', () => expect(birthdayCardKey('t1', 'p1', '20270110')).toBe('t1_birthday_p1_2027'));

it('builds a delivered card without an author', () => {
  const built = buildTemplateCard(template() as CongratsTemplateModel, { key: 'p1', firstName: 'Eva', lastName: 'Muster', gender: 'female' }, '20270110');
  expect(built).toMatchObject({
    tenants: ['t1'], authorUid: '', authorKey: '', authorName: 'Seeclub', recipientKey: 'p1', recipientName: 'Eva Muster', date: '20270110',
    showUntil: '20270117', templateKey: 't1_birthday', delivered: true, shownAt: '', title: 'Liebe Eva', sharedWith: [], sharedTenant: '', filePath: '',
  });
  expect(built).not.toHaveProperty('okey');
});

describe('runCongratsBirthdays', () => {
  let store: FakeStore;
  const member = (key: string, person: object = {}, dob = '19800110') => {
    store.docs.set(`persons/${key}`, { firstName: 'Eva', lastName: 'Muster', gender: 'female', ...person });
    store.docs.set(`users/u-${key}`, { personKey: key, tenants: ['t1'] });
    store.docs.set(`memberships/m-${key}`, { orgKey: 'club', memberKey: key, memberModelType: 'person', dateOfExit: '' });
    store.docs.set(`addresses/a-${key}`, { parentKey: `person.${key}`, addressChannel: 'dob', dob });
  };
  const run = () => runCongratsBirthdays(now, store.db);
  const cards = () => store.list('congrats').map(card => card.id);
  const lastRun = () => store.docs.get('congratsTemplates/t1_birthday')?.['lastRun'];
  const setTemplate = (o: object = {}) => {
    const { okey, ...data } = template(o);
    store.docs.set(`congratsTemplates/${okey}`, data);
  };
  beforeEach(() => {
    vi.restoreAllMocks();
    store = new FakeStore();
    state.bucket = store.bucket;
    store.docs.set('app-config/t1', { ownerOrgId: 'club' });
    setTemplate();
    member('p1');
  });

  it('creates one card for a member with two logins and two memberships', async () => {
    store.docs.set('users/second', { personKey: 'p1', tenants: ['t1'] });
    store.docs.set('memberships/second', { orgKey: 'club', memberKey: 'p1', memberModelType: 'person', dateOfExit: '' });
    member('p2', {}, '19800111');
    await run();
    expect(cards()).toEqual(['t1_birthday_p1_2027']);
    expect(lastRun()).toBe('20270110');
  });

  it('takes the app id as the club when no club is set', async () => {
    store.docs.set('app-config/t1', { ownerOrgId: '' });
    store.docs.set('memberships/m-p1', { orgKey: 't1', memberKey: 'p1', memberModelType: 'person', dateOfExit: '' });
    await run();
    expect(cards()).toHaveLength(1);
  });

  it.each([
    ['a login in another app only', 'users/u-p1', { tenants: ['t2'] }],
    ['an archived login', 'users/u-p1', { isArchived: true }],
    ['a membership that ended', 'memberships/m-p1', { dateOfExit: '20261231' }],
    ['an archived person', 'persons/p1', { isArchived: true }],
    ['a deceased person', 'persons/p1', { isDeceased: true }],
    ['an archived date of birth', 'addresses/a-p1', { isArchived: true }],
  ])('makes no card for %s', async (_, path, change) => {
    store.docs.set(path, { ...store.docs.get(path), ...change });
    await run();
    expect(cards()).toEqual([]);
    expect(lastRun()).toBe('20270110');
  });

  it.each([['', 1], [undefined, 1], ['t1_birthday', 2]])('respects a card of that day with templateKey %s', async (templateKey, count) => {
    store.docs.set('congrats/other', { recipientKey: 'p1', tenants: ['t1'], date: '20270110', templateKey });
    await run();
    expect(cards()).toHaveLength(count);
  });

  it('ignores a personal card of another app or day', async () => {
    store.docs.set('congrats/a', { recipientKey: 'p1', tenants: ['t2'], date: '20270110' });
    store.docs.set('congrats/b', { recipientKey: 'p1', tenants: ['t1'], date: '20270109' });
    await run();
    expect(store.docs.has(CARD)).toBe(true);
  });

  it('skips damaged data and goes on', async () => {
    member('bad', {}, '1980-01');
    member('gone');
    store.docs.delete('persons/gone');
    await run();
    expect(cards()).toEqual(['t1_birthday_p1_2027']);
    expect(lastRun()).toBe('20270110');
  });

  it.each([['first', 'addresses/0'], ['last', 'addresses/z']])('finds the date of birth when an empty second entry comes %s', async (_, path) => {
    const own = store.docs.get('addresses/a-p1') as Record<string, unknown>;
    store.docs.delete('addresses/a-p1');
    const entries: [string, Record<string, unknown>][] = [['addresses/m', own], [path, { ...own, dob: '' }]];
    for (const [key, data] of entries.sort(([a], [b]) => a.localeCompare(b))) store.docs.set(key, data);
    await run();
    expect(cards()).toHaveLength(1);
  });

  it('comes back when one card failed, and logs no person', async () => {
    const logged = [vi.spyOn(logger, 'error'), vi.spyOn(logger, 'info')].map(spy => spy.mockImplementation(() => undefined));
    member('p2');
    store.failing.add('congrats/t1_birthday_p2_2027');
    await run();
    expect(cards()).toEqual(['t1_birthday_p1_2027']);
    expect(lastRun()).toBe('20270109');
    expect(logged[0]).toHaveBeenCalled();
    const text = logged.flatMap(spy => spy.mock.calls.flat()).map(x => (x instanceof Error ? x.message : JSON.stringify(x))).join(' ');
    expect(text).not.toMatch(/p2|Eva|1980|0110/);
    store.failing.clear();
    await run();
    expect(cards()).toHaveLength(2);
    expect(lastRun()).toBe('20270110');
  });

  it('leaves a card that exists as it is', async () => {
    setTemplate({ files: { default: { filePath: 'src/d.html', fileName: 'd.html', fileType: 'text/html' } } });
    store.files.add('src/d.html');
    store.docs.set(CARD, { recipientKey: 'p1', tenants: ['t1'], date: '20270110', templateKey: 't1_birthday', shownAt: '20270110080000' });
    await run();
    expect(store.docs.get(CARD)?.['shownAt']).toBe('20270110080000');
    expect([...store.files]).toEqual(['src/d.html']);
    expect(lastRun()).toBe('20270110');
  });

  it('forgets the last run while switched off, so that switching on starts with today', async () => {
    setTemplate({ isActive: false, lastRun: '20260601' });
    await run();
    expect(cards()).toEqual([]);
    expect(lastRun()).toBe('');
    const update = vi.spyOn(store.docs, 'set');
    await run();
    expect(update).not.toHaveBeenCalled();
  });

  it('copies the drawing for everybody else when there is no own one', async () => {
    setTemplate({ files: { female: { filePath: 'src/f.html', fileName: 'f.html', fileType: 'text/html' }, default: { filePath: 'src/d.svg', fileName: 'd.svg', fileType: 'image/svg+xml' } } });
    store.files.add('src/f.html').add('src/d.svg');
    store.docs.set('persons/p1', { firstName: 'Max', lastName: 'Muster', gender: 'male' });
    await run();
    const card = store.docs.get(CARD);
    expect(card).toMatchObject({ fileName: 'd.svg', fileType: 'image/svg+xml' });
    expect(card?.['filePath']).toMatch(/^tenant\/t1\/congrats\/t1_birthday_p1_2027\/[\w-]+\.svg$/);
    expect(store.files.has(card?.['filePath'] as string)).toBe(true);
  });

  it('keeps no copy of the drawing when the card fails', async () => {
    setTemplate({ files: { default: { filePath: 'src/d.svg', fileName: 'd.svg', fileType: 'image/svg+xml' } } });
    store.files.add('src/d.svg');
    store.failing.add(CARD);
    await run();
    expect([...store.files]).toEqual(['src/d.svg']);
  });

  it('goes on with the next app when one template fails', async () => {
    store.docs.set('congratsTemplates/broken', { isActive: true, lastRun: '', tenants: undefined });
    store.docs.set('congratsTemplates/t1_birthday', { ...store.docs.get('congratsTemplates/t1_birthday') });
    await run();
    expect(store.docs.has(CARD)).toBe(true);
  });
});
