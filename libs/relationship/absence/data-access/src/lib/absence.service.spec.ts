import { PLATFORM_ID, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/shared-data-access', async () => {
  const { InjectionToken } = await import('@angular/core');
  return { APP_STORE_MIN: new InjectionToken('APP_STORE_MIN'), FirestoreService: class {} };
});

import { APP_STORE_MIN, FirestoreService } from '@okr/shared-data-access';
import { AbsenceModel, AppConfig, AvatarInfo, DbQuery, UserModel } from '@okr/shared-models';
import { getSystemQuery } from '@okr/shared-util-core';

import { AbsenceService } from './absence.service';

const person = (key: string, modelType = 'person') => ({ key, modelType, name1: 'Anna', name2: 'Muster' }) as AvatarInfo;

function absence(personKey: string, fromDate: string, toDate: string): AbsenceModel {
  const model = new AbsenceModel('scs');
  Object.assign(model, { okey: `${personKey}-${toDate}`, personKey, person: person(personKey), fromDate, toDate, reason: 'Ferien' });
  return model;
}

describe('AbsenceService', () => {
  let answers: Subject<{ items: AbsenceModel[]; fromCache: boolean; failed: boolean }>;
  /** the live query */
  let searchDataWithMeta: ReturnType<typeof vi.fn>;
  /** the absences of one person */
  let searchData: ReturnType<typeof vi.fn>;
  let createModel: ReturnType<typeof vi.fn>;
  let updateModel: ReturnType<typeof vi.fn>;
  let deleteModel: ReturnType<typeof vi.fn>;
  const currentUser = signal<UserModel | undefined>(undefined);
  const appConfig = signal({} as AppConfig);
  const isAppConfigSettled = signal(true);
  const tenantId = signal('scs');
  const user = { personKey: 'Own1' } as UserModel;

  function create(): AbsenceService {
    const service = TestBed.inject(AbsenceService);
    TestBed.tick();
    return service;
  }

  /** the server has answered */
  const answer = (items: AbsenceModel[]) => answers.next({ items, fromCache: false, failed: false });
  const lastQueryValue = (key: string) => (searchDataWithMeta.mock.lastCall?.[1] as DbQuery[]).find((q) => q.key === key)?.value;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 0, 3, 12));
    currentUser.set(user);
    appConfig.set({} as AppConfig);
    isAppConfigSettled.set(true);
    tenantId.set('scs');
    answers = new Subject();
    searchDataWithMeta = vi.fn(() => answers);
    searchData = vi.fn(() => of([]));
    createModel = vi.fn(async () => 'new');
    updateModel = vi.fn(async () => 'upd');
    deleteModel = vi.fn(async () => 'del');
    TestBed.configureTestingModule({
      providers: [
        { provide: FirestoreService, useValue: { searchData, searchDataWithMeta, createModel, updateModel, deleteModel } },
        { provide: APP_STORE_MIN, useValue: { currentUser, appConfig, isAppConfigSettled, tenantId } },
      ],
    });
  });

  afterEach(() => vi.useRealTimers());

  it('opens no query while nobody is signed in', () => {
    currentUser.set(undefined);
    const service = create();
    expect(searchDataWithMeta).not.toHaveBeenCalled();
    expect(service.all()).toEqual([]);
  });

  it('opens no query when the block is off', () => {
    appConfig.set({ enabledFeatures: ['calevent'] } as unknown as AppConfig);
    const service = create();
    expect(service.isEnabled()).toBe(false);
    expect(searchDataWithMeta).not.toHaveBeenCalled();
    expect(service.all()).toEqual([]);
  });

  it('waits for the app config, then opens the query for a tenant without a stored feature list', () => {
    isAppConfigSettled.set(false);
    const service = create();
    expect(service.isEnabled()).toBe(false);
    expect(searchDataWithMeta).not.toHaveBeenCalled();
    expect([service.isLoading(), service.loadFailed()]).toEqual([true, false]); // «nobody is away» would be wrong
    isAppConfigSettled.set(true);
    TestBed.tick();
    expect(service.isEnabled()).toBe(true);
    expect(searchDataWithMeta).toHaveBeenCalledTimes(1);
  });

  it('never opens a query when the loaded app config has the block off', () => {
    isAppConfigSettled.set(false);
    const service = create();
    appConfig.set({ enabledFeatures: ['calevent'] } as unknown as AppConfig);
    isAppConfigSettled.set(true);
    TestBed.tick();
    expect(searchDataWithMeta).not.toHaveBeenCalled();
    expect(service.isLoading()).toBe(false);
  });

  it('is not loading while nobody is signed in, also before the app config is here', () => {
    currentUser.set(undefined);
    isAppConfigSettled.set(false);
    expect(create().isLoading()).toBe(false);
  });

  it('queries this tenant, not archived, ending today or later', () => {
    create();
    expect(searchDataWithMeta).toHaveBeenCalledTimes(1);
    expect(searchDataWithMeta).toHaveBeenCalledWith(
      'absences', [...getSystemQuery('scs'), { key: 'toDate', operator: '>=', value: '20270103' }], 'toDate', 'asc');
  });

  it('keeps the query open when the user document changes', () => {
    create();
    currentUser.set({ ...user } as UserModel);
    TestBed.tick();
    expect(searchDataWithMeta).toHaveBeenCalledTimes(1);
  });

  it('answers the lookups from the one query, ignoring the case of the person key', () => {
    const service = create();
    answer([absence('P1', '20270101', '20270110')]);
    expect(service.current('p1')?.toDate).toBe('20270110');
    expect(service.absenceOn('p1', '20270111')).toBeUndefined();
    expect(service.absencesBetween('p1', '20270109', '20270120')).toHaveLength(1);
    expect(searchDataWithMeta).toHaveBeenCalledTimes(1);
  });

  it('is loading until the query has answered, and stays loaded over midnight', () => {
    const service = create();
    expect(service.isLoading()).toBe(true);
    expect(service.all()).toEqual([]);
    answer([]);
    expect(service.isLoading()).toBe(false);
    vi.setSystemTime(new Date(2027, 0, 4, 7));
    window.dispatchEvent(new Event('focus'));
    TestBed.tick();
    expect(searchDataWithMeta).toHaveBeenCalledTimes(2);
    expect(service.isLoading()).toBe(false);
  });

  it('is loading after signing in, and not while there is nothing to load', () => {
    currentUser.set(undefined);
    const service = create();
    expect(service.isLoading()).toBe(false);
    currentUser.set(user);
    TestBed.tick();
    expect(service.isLoading()).toBe(true);
  });

  describe('without a confirmed answer', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(new Date(2027, 0, 3, 12));
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    });
    afterEach(() => vi.restoreAllMocks());

    it('has failed when the query fails, and recovers with the next answer', () => {
      const service = create();
      expect(service.loadFailed()).toBe(false);
      answers.next({ items: [], fromCache: false, failed: true });
      expect([service.loadFailed(), service.isLoading()]).toEqual([true, false]);
      expect(service.all()).toEqual([]);
      answer([absence('p1', '20270101', '20270110')]);
      expect(service.loadFailed()).toBe(false);
      expect(service.all()).toHaveLength(1);
    });

    it('waits for the server while the cache is empty, but not forever', () => {
      const service = create();
      answers.next({ items: [], fromCache: true, failed: false });
      expect([service.loadFailed(), service.isLoading()]).toEqual([false, true]);
      vi.advanceTimersByTime(10_000);
      expect([service.loadFailed(), service.isLoading()]).toEqual([true, false]);
      answer([]);
      expect([service.loadFailed(), service.isLoading()]).toEqual([false, false]);
    });

    it('does not wait when the server answers in time', () => {
      const service = create();
      answers.next({ items: [], fromCache: true, failed: false });
      answer([]);
      vi.advanceTimersByTime(60_000);
      expect([service.loadFailed(), service.isLoading()]).toEqual([false, false]);
    });

    it('has failed at once when offline with an empty cache', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const service = create();
      answers.next({ items: [], fromCache: true, failed: false });
      expect([service.loadFailed(), service.isLoading()]).toEqual([true, false]);
    });

    it('trusts absences from the cache', () => {
      const service = create();
      answers.next({ items: [absence('p1', '20270101', '20270110')], fromCache: true, failed: false });
      expect([service.loadFailed(), service.isLoading()]).toEqual([false, false]);
      expect(service.all()).toHaveLength(1);
    });

    it('has not failed when there is nothing to load any more', () => {
      const service = create();
      answers.next({ items: [], fromCache: false, failed: true });
      currentUser.set(undefined);
      TestBed.tick();
      expect([service.loadFailed(), service.isLoading()]).toEqual([false, false]);
    });
  });

  it('empties the list after signing out', () => {
    const service = create();
    answer([absence('p1', '20270101', '20270110')]);
    expect(service.all()).toHaveLength(1);
    currentUser.set(undefined);
    TestBed.tick();
    expect(service.all()).toEqual([]);
  });

  it.each([
    ['the app returns to the foreground', () => document.dispatchEvent(new Event('visibilitychange'))],
    ['the window gets the focus', () => window.dispatchEvent(new Event('focus'))],
  ])('moves to the new day when %s', (_, wakeUp) => {
    const service = create();
    answer([absence('p1', '20270101', '20270103')]);
    const before = service.all();
    vi.setSystemTime(new Date(2027, 0, 4, 7));
    wakeUp();
    TestBed.tick();
    expect(service.today()).toBe('20270104');
    expect(lastQueryValue('toDate')).toBe('20270104');
    expect(service.all()).toBe(before); // kept until the new query answers
    expect(service.current('p1')).toBeUndefined(); // ended on 20270103, before the new query answers
  });

  describe('while the app stays open', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(new Date(2027, 0, 3, 23, 59, 30));
    });

    it('moves to the new day at every local midnight', () => {
      const service = create();
      vi.advanceTimersByTime(29_999);
      expect(service.today()).toBe('20270103');
      vi.advanceTimersByTime(1);
      TestBed.tick();
      expect(service.today()).toBe('20270104');
      expect(lastQueryValue('toDate')).toBe('20270104');
      vi.advanceTimersByTime(24 * 3_600_000);
      expect(service.today()).toBe('20270105');
    });

    it('waits for the next midnight after the app was asleep', () => {
      const service = create();
      vi.setSystemTime(new Date(2027, 0, 5, 23, 59)); // the timer stood still meanwhile
      window.dispatchEvent(new Event('focus'));
      expect(service.today()).toBe('20270105');
      vi.advanceTimersByTime(60_000);
      expect(service.today()).toBe('20270106');
      expect(vi.getTimerCount()).toBe(1);
    });

    it('leaves no timer behind', () => {
      create();
      expect(vi.getTimerCount()).toBe(1);
      TestBed.resetTestingModule();
      expect(vi.getTimerCount()).toBe(0);
    });

    it('sets no timer on the server', () => {
      TestBed.overrideProvider(PLATFORM_ID, { useValue: 'server' });
      create();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('warns about a task for somebody who is away', () => {
    const service = create();
    answer([absence('p1', '20270101', '20270110')]);
    expect(service.forTask(person('p1'), '')?.toDate).toBe('20270110');
  });

  it('gives no task warning for oneself or a non-person', () => {
    const service = create();
    answer([absence('own1', '20270101', '20270110'), absence('o1', '20270101', '20270110')]);
    expect(service.forTask(person('own1'), '')).toBeUndefined();
    expect(service.forTask(person('o1', 'org'), '')).toBeUndefined();
    expect(service.forTask(undefined, '')).toBeUndefined();
    expect(service.forTask({ modelType: 'person' } as AvatarInfo, '')).toBeUndefined(); // no key
  });

  it('answers as before when a listed person key is empty', () => {
    const service = create();
    answer([absence('', '20270101', '20270110')]);
    expect(service.current('')).toBeUndefined();
    expect(service.current(undefined)).toBeUndefined();
  });

  it('lists all absences of a person of this tenant, past ones included', () => {
    const service = create();
    searchData.mockClear();
    service.listOfPerson('p1');
    expect(searchData).toHaveBeenCalledWith(
      'absences', [...getSystemQuery('scs'), { key: 'personKey', operator: '==', value: 'p1' }], 'toDate', 'asc');
  });

  it('lists nothing for an empty person key', async () => {
    const service = create();
    searchData.mockClear();
    expect(await firstValueFrom(service.listOfPerson(''))).toEqual([]);
    expect(searchData).not.toHaveBeenCalled();
  });

  it('creates and updates with the search index, without a user', async () => {
    const service = create();
    const model = absence('p1', '20270101', '20270110');
    expect(await service.create(model)).toBe('new');
    expect(await service.update(model)).toBe('upd');
    const written = { ...model, index: 'n:Anna Muster' };
    expect(createModel.mock.calls[0]).toEqual(['absences', written, undefined, undefined]);
    expect(updateModel.mock.calls[0]).toEqual(['absences', written, false, undefined, undefined]);
  });

  it('deletes through deleteModel without a user and keeps the reason', async () => {
    const service = create();
    const model = absence('p1', '20270101', '20270110');
    deleteModel.mockImplementation(async (_, m: AbsenceModel) => { m.isArchived = true; return m.okey; });
    expect(await service.delete(model)).toBe(model.okey);
    expect(deleteModel.mock.calls[0]).toHaveLength(4); // no user
    expect(deleteModel.mock.calls[0][1]).toMatchObject({ okey: model.okey, reason: 'Ferien' });
    expect(model.isArchived).toBe(false);
  });

  it('passes the error message of the caller on, for the one toast of a failed write', async () => {
    const service = create();
    const model = absence('p1', '20270101', '20270110');
    await service.create(model, 'failed');
    await service.update(model, 'failed');
    await service.delete(model, 'failed');
    expect(createModel.mock.calls[0].slice(2)).toEqual([undefined, 'failed']);
    expect(updateModel.mock.calls[0].slice(2)).toEqual([false, undefined, 'failed']);
    expect(deleteModel.mock.calls[0].slice(2)).toEqual([undefined, 'failed']);
  });
});
