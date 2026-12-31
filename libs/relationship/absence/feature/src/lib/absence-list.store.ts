import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AbsenceModel, MembershipCollection, MembershipModel } from '@okr/shared-models';
import { lazyService, resourceParams } from '@okr/shared-util-angular';
import { getSystemQuery, isActiveMembership } from '@okr/shared-util-core';

import { AbsenceService, checkAnswer, CheckedAnswer } from '@okr/relationship-absence-data-access';
import {
  ABSENCE_I18N_KEYS, absenceDateFilter, AbsenceI18n, currentAbsences, filterAbsences, mayChangeAbsence, mayEnterForOthers,
} from '@okr/relationship-absence-util';

import { loadAbsenceStore } from './absence-store.loader';

/** `none`: nobody is away; `none_on_date`: nobody on the chosen day; `no_match`: name or group hide those who are away */
export type AbsenceEmptyReason = 'none' | 'none_on_date' | 'no_match';

/** the buttons of a row's ActionSheet */
export type AbsenceAction = 'absence.details' | 'absence.edit' | 'absence.delete' | 'cancel';

export type AbsenceListState = {
  searchTerm: string;
  /** StoreDate as entered; '' = no filter. A day before today is refused, see `isDatePast`. */
  date: string;
  /** okey of a group; '' = everybody */
  groupKey: string;
};

const initialState: AbsenceListState = { searchTerm: '', date: '', groupKey: '' };

/** The list «Abwesenheiten»: its filters over the live query of `AbsenceService`. Provided by `AbsenceList`. */
export const AbsenceListStore = signalStore(
  withState(initialState),
  withProps(() => ({
    absenceService: inject(AbsenceService),
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modelSelectService: inject(ModelSelectService),
    i18n: inject(I18nService).translateAll(ABSENCE_I18N_KEYS) as AbsenceI18n,
    absenceStore: lazyService(inject(Injector), loadAbsenceStore),
  })),
  withProps((store) => ({
    // same query (and index) as the group choice of the person selection
    groupMembershipsResource: rxResource({
      params: resourceParams(() => ({ groupKey: store.groupKey(), tenantId: store.appStore.tenantId() })),
      stream: ({ params }) => {
        if (!params.groupKey) return of<CheckedAnswer<MembershipModel>>({ items: [], state: 'loaded' });
        const query = getSystemQuery(params.tenantId);
        query.push({ key: 'memberModelType', operator: '==', value: 'person' });
        query.push({ key: 'orgKey', operator: '==', value: params.groupKey });
        query.push({ key: 'orgModelType', operator: '==', value: 'group' });
        return store.firestoreService.searchDataWithMeta<MembershipModel>(MembershipCollection, query, 'memberName2', 'asc')
          .pipe(checkAnswer());
      },
    }),
  })),
  withComputed((store) => ({
    /** undefined without a group filter; value() would throw after an error */
    groupAnswer: computed((): CheckedAnswer<MembershipModel> | undefined => {
      if (!store.groupKey()) return undefined;
      const resource = store.groupMembershipsResource;
      if (resource.hasValue()) return resource.value();
      return { items: [], state: resource.error() ? 'failed' : 'loading' };
    }),
  })),
  withComputed((store) => ({
    /** current and future ones, unfiltered */
    absences: computed(() => currentAbsences(store.absenceService.all(), store.absenceService.today())),
    dateFilter: computed(() => absenceDateFilter(store.date(), store.absenceService.today())),
    /** the active person members of the chosen group; undefined = no group filter */
    groupMemberKeys: computed(() => {
      const answer = store.groupAnswer();
      if (!answer) return undefined;
      const today = store.absenceService.today();
      return new Set(answer.items
        .filter((m) => isActiveMembership(m, today))
        .map((m) => m.memberKey));
    }),
    isLoading: computed(() => !store.appStore.currentUser() || store.absenceService.isLoading()
      || store.groupAnswer()?.state === 'loading'),
    /** the absences or the members of the group could not be loaded: an empty list says nothing then */
    loadFailed: computed(() => store.absenceService.loadFailed() || store.groupAnswer()?.state === 'failed'),
    mayEnterForOthers: computed(() => mayEnterForOthers(store.appStore.currentUser())),
  })),
  withComputed((store) => ({
    filteredAbsences: computed(() => filterAbsences(store.absences(), {
      searchTerm: store.searchTerm(), date: store.dateFilter(), personKeys: store.groupMemberKeys(),
    })),
    isDatePast: computed(() => !!store.date() && !store.dateFilter()),
    /** why the list is empty; it never says that nobody is away while a filter hides somebody */
    emptyReason: computed((): AbsenceEmptyReason => {
      const date = store.dateFilter();
      if (filterAbsences(store.absences(), { searchTerm: '', date }).length > 0) return 'no_match';
      return date ? 'none_on_date' : 'none';
    }),
  })),
  withMethods((store) => ({
    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm });
    },

    setDate(date: string): void {
      patchState(store, { date });
    },

    setGroupKey(groupKey: string): void {
      patchState(store, { groupKey });
    },

    /** Details for everybody; the person, privileged and memberAdmin may also change and delete. */
    actions(absence: AbsenceModel): AbsenceAction[] {
      return mayChangeAbsence(absence, store.appStore.currentUser())
        ? ['absence.details', 'absence.edit', 'absence.delete', 'cancel']
        : ['absence.details', 'cancel'];
    },

    /** Enters an absence for somebody else: the person is chosen first. One's own is entered in the profile. */
    async add(): Promise<void> {
      if (!store.mayEnterForOthers()) return;
      const person = await store.modelSelectService.selectPersonAvatar();
      if (!person?.key) return;
      await (await store.absenceStore()).add(person);
    },

    async edit(absence: AbsenceModel): Promise<void> {
      await (await store.absenceStore()).edit(absence);
    },

    async remove(absence: AbsenceModel): Promise<void> {
      await (await store.absenceStore()).remove(absence);
    },
  })),
);
