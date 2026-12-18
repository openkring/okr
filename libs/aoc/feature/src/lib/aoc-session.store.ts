// libs/aoc/feature/src/lib/aoc-session.store.ts
import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Observable, firstValueFrom } from 'rxjs';
import { Router } from '@angular/router';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SessionCollection, SessionModel } from '@okr/shared-models';
import { PersonEditModal } from '@okr/subject-person-feature';
import { DurationPickerModal } from '@okr/shared-ui';
import { DateFormat, convertDateFormatToString, getTodayStr, subDuration } from '@okr/shared-util-core';
import { exportCsv, getExportFileName, navigateByUrl, showToast } from '@okr/shared-util-angular';
import { getLoggedInUsers, getSessionStatus, SessionSortField, SessionStatus, sortSessions } from '@okr/session-util';
import { AOC_I18N_KEYS } from '@okr/aoc-util';
import { UserService } from '@okr/user-data-access';
import { PersonService } from '@okr/subject-person-data-access';

export type StatusFilter = 'all' | SessionStatus;

export type AocSessionState = {
  searchTerm: string;
  selectedStatus: StatusFilter;
  selectedUserKey: string;   // '' = no user filter; set by clicking a logged-in-user chip
  fromDateTime: string;   // StoreDateTime (lower bound)
  toDateTime: string;     // StoreDateTime upper bound; '' = open-ended (live "now"), so newly started sessions keep streaming in
  hiddenUserKeys: string[];
  hiddenAnonymous: boolean;   // hide all sessions without a userKey
  sortField: SessionSortField;
  sortAscending: boolean;
};

function lastWeekFrom(): string {
  const now = getTodayStr(DateFormat.StoreDateTime);
  return subDuration(now, { days: 7 }, DateFormat.StoreDateTime);
}

const initialState: AocSessionState = {
  searchTerm: '',
  selectedStatus: 'all',
  selectedUserKey: '',
  fromDateTime: lastWeekFrom(),
  // Open-ended by default: a frozen upper bound would exclude every session that (re)starts
  // after the page was opened — including the admin's own current session, which is torn down
  // and recreated on every tab-hide/app-background. A custom range (changeDuration) sets a real 'to'.
  toDateTime: '',
  hiddenUserKeys: [],
  hiddenAnonymous: false,
  sortField: 'started',
  sortAscending: false,   // newest first, as the query delivers them
};

export const AocSessionStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    router: inject(Router),
    userService: inject(UserService),
    personService: inject(PersonService),
    i18nService: inject(I18nService),
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(AOC_I18N_KEYS),
    sessionsResource: rxResource({
      params: () => ({
        tenantId: store.appStore.tenantId(),
        from: store.fromDateTime(),
        to: store.toDateTime(),
      }),
      stream: ({ params }): Observable<SessionModel[]> => {
        // No isArchived clause -> matches the existing (tenants CONTAINS, startedAt DESC) index.
        // The upper bound is only applied for an explicit custom range; the default view is
        // open-ended so live/newly-started sessions keep streaming in.
        const query = [
          { key: 'tenants', operator: 'array-contains', value: params.tenantId },
          { key: 'startedAt', operator: '>=', value: params.from },
        ];
        if (params.to) query.push({ key: 'startedAt', operator: '<=', value: params.to });
        return store.firestoreService.searchData<SessionModel>(SessionCollection, query, 'startedAt', 'desc');
      },
    }),
  })),
  withComputed(state => ({
    isLoading: computed(() => state.sessionsResource.isLoading()),
    allSessions: computed(() => state.sessionsResource.value() ?? []),
    currentUser: computed(() => state.appStore.currentUser()),
  })),
  withComputed(state => ({
    filteredSessions: computed(() => {
      const now = Date.now();
      const term = state.searchTerm();
      const status = state.selectedStatus();
      const hidden = new Set(state.hiddenUserKeys());
      const hideAnon = state.hiddenAnonymous();
      const userKey = state.selectedUserKey();
      const filtered = state.allSessions().filter(s => {
        if (!s.userKey && hideAnon) return false;
        if (s.userKey && hidden.has(s.userKey)) return false;
        if (userKey && s.userKey !== userKey) return false;
        if (status !== 'all' && getSessionStatus(s, now) !== status) return false;
        if (term) {
          const idx = (s.index || `${s.userEmail} ${s.browser} ${s.os}`).toLowerCase();
          if (!idx.includes(term)) return false;
        }
        return true;
      });
      return sortSessions(filtered, state.sortField(), state.sortAscending(), now);
    }),
    /** Number of sessions per status (over all loaded sessions), for the status filter chips. */
    statusCounts: computed(() => {
      const now = Date.now();
      const counts: Record<SessionStatus, number> = { active: 0, stale: 0, orphaned: 0, ended: 0 };
      for (const s of state.allSessions()) counts[getSessionStatus(s, now)]++;
      return counts;
    }),
    activeCount: computed(() => state.allSessions().filter(s => s.isActive).length),
    uniqueUserCount: computed(() => new Set(state.allSessions().filter(s => s.userKey).map(s => s.userKey)).size),
    anonymousCount: computed(() => state.allSessions().filter(s => !s.userKey).length),
    // hidden users are not advertised at the top either
    loggedInUsers: computed(() => {
      const hidden = new Set(state.hiddenUserKeys());
      return getLoggedInUsers(state.allSessions(), Date.now()).filter(u => !hidden.has(u.userKey));
    }),
  })),
  withMethods(store => ({
    /* ---------------- filters ---------------- */
    setSearchTerm(term: string): void {
      patchState(store, { searchTerm: (term ?? '').toLowerCase() });
    },
    setStatus(status: string): void {
      patchState(store, { selectedStatus: (status || 'all') as StatusFilter });
    },
    setDuration(from: string, to: string): void {
      patchState(store, { fromDateTime: from, toDateTime: to });
    },
    /** Toggle the status filter; clicking the selected status again shows all statuses. */
    toggleStatusFilter(status: SessionStatus): void {
      patchState(store, { selectedStatus: store.selectedStatus() === status ? 'all' : status });
    },
    /** Sort by the given column; clicking the current sort column again flips the direction. */
    setSort(field: SessionSortField): void {
      if (store.sortField() === field) {
        patchState(store, { sortAscending: !store.sortAscending() });
      } else {
        // time and version read naturally newest-first; text columns A→Z; status from active to ended
        patchState(store, { sortField: field, sortAscending: !(field === 'started' || field === 'version') });
      }
    },
    /** Toggle the list filter for a single user; clicking the selected chip again clears it. */
    toggleUserFilter(userKey: string): void {
      patchState(store, { selectedUserKey: store.selectedUserKey() === userKey ? '' : userKey });
    },
    hideUser(session: SessionModel): void {
      if (!session.userKey) return;
      if (store.hiddenUserKeys().includes(session.userKey)) return;
      patchState(store, {
        hiddenUserKeys: [...store.hiddenUserKeys(), session.userKey],
        // don't leave the list filtered to a user that is no longer shown
        selectedUserKey: store.selectedUserKey() === session.userKey ? '' : store.selectedUserKey(),
      });
    },
    /** Hide every anonymous (no-userKey) session from the list. */
    hideAnonymous(): void {
      patchState(store, { hiddenAnonymous: true });
    },
    clearHidden(): void {
      patchState(store, { hiddenUserKeys: [], hiddenAnonymous: false });
    },
    reload(): void {
      store.sessionsResource.reload();
    },

    /* ---------------- context-menu actions ---------------- */
    async export(type: string): Promise<void> {
      if (type !== 'raw') return;
      const sessions = store.filteredSessions();
      if (sessions.length === 0) {
        showToast(store.toastController, store.i18n.session_export_empty());
        return;
      }
      const fmt = (sdt: string) => sdt ? convertDateFormatToString(sdt, DateFormat.StoreDateTime, DateFormat.ViewDateTime) : '';
      const header = ['userEmail', 'browser', 'os', 'appVersion', 'status', 'startedAt', 'endedAt', 'lastSeenAt', 'durationSeconds', 'userKey', 'okey'];
      const now = Date.now();
      const rows = sessions.map(s => [
        s.userEmail, s.browser, s.os, s.appVersion ?? '', getSessionStatus(s, now),
        fmt(s.startedAt), fmt(s.endedAt), fmt(s.lastSeenAt),
        String(s.durationSeconds), s.userKey, s.okey,
      ]);
      await exportCsv([header, ...rows], getExportFileName('sessions', 'csv'), undefined, { feature: 'aoc', pii: true });
      showToast(store.toastController, store.i18n.session_export_conf());
    },

    async showStatistics(): Promise<void> {
      const { SessionStatisticsModal } = await import('./session-statistics.modal');
      const modal = await store.modalController.create({
        component: SessionStatisticsModal,
        componentProps: { sessions: store.filteredSessions(), title: store.i18n.session_stats_title(), i18n: store.i18n },
      });
      await modal.present();
    },

    async showStatusInfo(): Promise<void> {
      const { SessionStatusInfoModal } = await import('./session-status-info.modal');
      const modal = await store.modalController.create({
        component: SessionStatusInfoModal,
        componentProps: { i18n: store.i18n },
      });
      await modal.present();
    },

    async changeDuration(): Promise<void> {
      const modal = await store.modalController.create({
        component: DurationPickerModal,
        cssClass: 'modal-fit',
        componentProps: {
          fromDateTime: store.fromDateTime(),
          toDateTime: store.toDateTime() || getTodayStr(DateFormat.StoreDateTime),
          showDate: true,
          showTime: false,
          i18n: {
            title: store.i18n.session_duration_title(),
            from: store.i18n.session_duration_from(),
            to: store.i18n.session_duration_to(),
            cancel: store.i18n.cancel(),
            save: store.i18n.save(),
          },
        },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data?.from && data?.to) {
        this.setDuration(data.from, data.to);
      }
    },

    /* ---------------- row actions ---------------- */
    async viewSession(session: SessionModel): Promise<void> {
      const { SessionDetailModal } = await import('./session-detail.modal');
      const modal = await store.modalController.create({
        component: SessionDetailModal,
        componentProps: { session, title: store.i18n.session_detail_title(), i18n: store.i18n },
      });
      await modal.present();
    },

    async editUser(session: SessionModel): Promise<void> {
      if (!session.userKey) return;
      await navigateByUrl(store.router, `/user/${session.userKey}`, { readOnly: false });
    },

    async editPerson(session: SessionModel): Promise<void> {
      if (!session.userKey) return;
      const user = await firstValueFrom(store.userService.read(session.userKey));
      if (!user?.personKey) return;
      const person = store.appStore.getPerson(user.personKey);
      if (!person) return;
      const modal = await store.modalController.create({
        component: PersonEditModal,
        componentProps: {
          person,
          currentUser: store.appStore.currentUser(),
          tagModel: 'person',
          tenantId: store.appStore.tenantId(),
          genders: store.appStore.getCategory('gender'),
          readOnly: false,
        },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data) {
        await store.personService.update(data, store.appStore.currentUser());
      }
    },
  })),
);
