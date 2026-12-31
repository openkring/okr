// What the list shows, and who may enter an absence for somebody else (no rendering).
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { concat, NEVER, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class FirestoreService {} }));
vi.mock('@okr/shared-feature', () => ({ AppStore: class AppStore {}, ModelSelectService: class ModelSelectService {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class I18nService {} }));
vi.mock('@okr/relationship-absence-data-access', async () => ({
  AbsenceService: class AbsenceService {},
  ...await vi.importActual<object>('../../../data-access/src/lib/absence-answer'),
}));
vi.mock('./absence-store.loader', async () => {
  const { InjectionToken } = await import('@angular/core');
  const token = new InjectionToken('AbsenceStore');
  return { loadAbsenceStore: async () => token };
});

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel, AvatarInfo, DbQuery, Roles, UserModel } from '@okr/shared-models';

import { AbsenceService } from '@okr/relationship-absence-data-access';

import { AbsenceListStore } from './absence-list.store';
import { loadAbsenceStore } from './absence-store.loader';

const person = (key: string, name1: string) => ({ key, name1, name2: 'Muster', modelType: 'person' }) as AvatarInfo;

function absence(personKey: string, name1: string, fromDate: string, toDate: string): AbsenceModel {
  return { ...new AbsenceModel('scs'), okey: personKey, personKey, person: person(personKey, name1), fromDate, toDate };
}

describe('AbsenceListStore', () => {
  const today = signal('20270103');
  const isLoading = signal(false);
  const loadFailed = signal(false);
  const all = signal<AbsenceModel[]>([]);
  const currentUser = signal<UserModel | undefined>(undefined);
  const searchDataWithMeta = vi.fn();
  const selectPersonAvatar = vi.fn();
  const absenceStore = { add: vi.fn(), edit: vi.fn(), remove: vi.fn() };

  const signIn = (roles: Roles) => currentUser.set({ personKey: 'me', roles } as UserModel);
  const create = () => TestBed.inject(AbsenceListStore);
  const shown = (store: ReturnType<typeof create>) => store.filteredAbsences().map((a) => a.personKey);

  beforeEach(async () => {
    vi.clearAllMocks();
    today.set('20270103');
    isLoading.set(false);
    loadFailed.set(false);
    all.set([
      absence('p1', 'Anna', '20270105', '20270110'),
      absence('p2', 'Beat', '20270101', '20270103'),
      absence('p3', 'Carla', '20270110', '20270120'),
    ]);
    signIn({ registered: true });
    searchDataWithMeta.mockReturnValue(of({ fromCache: false, failed: false, items: [
      { memberKey: 'p1', dateOfExit: '' },
      { memberKey: 'p3', dateOfExit: '20200101' },
    ] }));
    selectPersonAvatar.mockResolvedValue(person('p9', 'Dora'));
    TestBed.configureTestingModule({
      providers: [
        AbsenceListStore,
        { provide: AbsenceService, useValue: { today, isLoading, loadFailed, all } },
        { provide: AppStore, useValue: { currentUser, tenantId: () => 'scs', allGroups: () => [] } },
        { provide: FirestoreService, useValue: { searchDataWithMeta } },
        { provide: ModelSelectService, useValue: { selectPersonAvatar } },
        { provide: I18nService, useValue: { translateAll: () => ({}) } },
        { provide: await loadAbsenceStore(), useValue: absenceStore },
      ],
    });
  });

  it('shows current and future absences by start, without the ones that ended at midnight', () => {
    const store = create();
    expect(shown(store)).toEqual(['p2', 'p1', 'p3']);
    today.set('20270104');
    expect(shown(store)).toEqual(['p1', 'p3']);
    expect(store.absences()).toHaveLength(2);
  });

  it('shows who is away on a day, and ignores a day before today', () => {
    const store = create();
    store.setDate('20270110');
    expect(shown(store)).toEqual(['p1', 'p3']);
    expect(store.isDatePast()).toBe(false);
    store.setDate('20270102');
    expect(shown(store)).toEqual(['p2', 'p1', 'p3']);
    expect(store.isDatePast()).toBe(true);
    store.setDate('');
    expect(store.isDatePast()).toBe(false);
  });

  it('shows the active person members of a group', async () => {
    const store = create();
    store.setGroupKey('g1');
    TestBed.tick();
    await vi.waitFor(() => expect(store.isLoading()).toBe(false));
    expect(shown(store)).toEqual(['p1']);
    const query = searchDataWithMeta.mock.lastCall?.[1] as DbQuery[];
    expect(query.find((q) => q.key === 'orgKey')?.value).toBe('g1');
    expect(query.find((q) => q.key === 'memberModelType')?.value).toBe('person');
  });

  it('has failed when the absences could not be loaded', () => {
    const store = create();
    expect(store.loadFailed()).toBe(false);
    loadFailed.set(true);
    expect(store.loadFailed()).toBe(true);
  });

  it.each([
    ['fails', { items: [], fromCache: false, failed: true }, true],
    ['is empty and only from the cache while offline', { items: [], fromCache: true, failed: false }, true],
    ['confirms an empty group', { items: [], fromCache: false, failed: false }, false],
  ])('tells a group without members from one that could not be loaded: the query %s', async (_, answer, failed) => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    searchDataWithMeta.mockReturnValue(of(answer));
    const store = create();
    store.setGroupKey('g1');
    TestBed.tick();
    await vi.waitFor(() => expect(store.isLoading()).toBe(false));
    expect(store.loadFailed()).toBe(failed);
    store.setGroupKey('');
    expect(store.loadFailed()).toBe(false);
    onLine.mockRestore();
  });

  it('is loading while the cache knows no members and the server has not answered', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    searchDataWithMeta.mockReturnValue(concat(of({ items: [], fromCache: true, failed: false }), NEVER));
    const store = create();
    store.setGroupKey('g1');
    TestBed.tick();
    await vi.waitFor(() => expect(store.groupMembershipsResource.hasValue()).toBe(true));
    expect([store.isLoading(), store.loadFailed()]).toEqual([true, false]);
    onLine.mockRestore();
  });

  it.each<[string, () => void, string]>([
    ['nobody is away', () => all.set([]), 'none'],
    ['nobody is away on the day', () => undefined, 'none_on_date'],
  ])('says why it is empty: %s', (_, arrange, reason) => {
    const store = create();
    arrange();
    if (reason === 'none_on_date') store.setDate('20270201');
    expect(store.filteredAbsences()).toEqual([]);
    expect(store.emptyReason()).toBe(reason);
  });

  it('does not claim that nobody is away when name or group hide somebody', () => {
    const store = create();
    store.setDate('20270110');
    store.setSearchTerm('xyz');
    expect(store.emptyReason()).toBe('no_match');
  });

  it.each<Roles>([{ privileged: true }, { memberAdmin: true }])('enters an absence for the chosen person (%o)', async (roles) => {
    signIn(roles);
    await create().add();
    expect(absenceStore.add).toHaveBeenCalledWith(person('p9', 'Dora'));
  });

  it('refuses other roles before anybody is chosen', async () => {
    signIn({ registered: true, eventAdmin: true });
    await create().add();
    expect(selectPersonAvatar).not.toHaveBeenCalled();
    expect(absenceStore.add).not.toHaveBeenCalled();
  });

  it('enters nothing when no person was chosen', async () => {
    signIn({ privileged: true });
    selectPersonAvatar.mockResolvedValue(undefined);
    await create().add();
    expect(absenceStore.add).not.toHaveBeenCalled(); // without a person it would be one's own
  });

  it('offers changing and deleting only to those who may', () => {
    const store = create();
    const everything = ['absence.details', 'absence.edit', 'absence.delete', 'cancel'];
    expect(store.actions(all()[0])).toEqual(['absence.details', 'cancel']);
    expect(store.actions(absence('me', 'Eva', '20270105', '20270106'))).toEqual(everything);
    signIn({ privileged: true });
    expect(store.actions(all()[0])).toEqual(everything);
    signIn({ memberAdmin: true });
    expect(store.actions(all()[0])).toEqual(everything);
  });
});
