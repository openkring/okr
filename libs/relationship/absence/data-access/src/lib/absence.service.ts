import { isPlatformBrowser } from '@angular/common';
import { computed, DestroyRef, inject, Injectable, PLATFORM_ID, signal } from '@angular/core';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { filter, fromEvent, merge, Observable, of, switchMap } from 'rxjs';

import { APP_STORE_MIN, FirestoreService } from '@okr/shared-data-access';
import { AbsenceCollection, AbsenceModel, AvatarInfo } from '@okr/shared-models';
import { DateFormat, getSystemQuery, getTodayStr } from '@okr/shared-util-core';

import {
  absenceForTask, absenceOn, absencesBetween, getAbsenceIndex, isAbsenceEnabledIn,
} from '@okr/relationship-absence-util';

import { checkAnswer } from './absence-answer';

const NO_ABSENCES: AbsenceModel[] = [];

/**
 * The one live query on the Abwesenheiten: this tenant, not archived, ending today or later. It listens only while
 * somebody is signed in and the feature block is on; every icon and warning reads the same signal.
 *
 * Writes pass no user to FirestoreService: that would add a «created» comment every member can read.
 */
@Injectable({ providedIn: 'root' })
export class AbsenceService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly appStore = inject(APP_STORE_MIN);
  private readonly platformId = inject(PLATFORM_ID);

  private readonly currentDay = signal(getTodayStr(DateFormat.StoreDate));
  private midnightTimer: ReturnType<typeof setTimeout> | undefined;
  /** Today as StoreDate, renewed at midnight and when the app returns to the foreground. */
  public readonly today = this.currentDay.asReadonly();
  /** Whether the feature block is on; false until the app config is here, as a missing feature list means «on». */
  public readonly isEnabled = computed(() =>
    this.appStore.isAppConfigSettled() && isAbsenceEnabledIn(this.appStore.appConfig().enabledFeatures));

  /** What the live query depends on; `tenantId` is '' while there is nothing to listen to. */
  private readonly params = computed(
    () => ({
      tenantId: this.appStore.currentUser() && this.isEnabled() ? this.appStore.tenantId() : '',
      today: this.today(),
    }),
    { equal: (a, b) => a.tenantId === b.tenantId && a.today === b.today }
  );

  /** undefined while nothing has answered yet; at midnight the old list stays until the new query answers */
  private readonly answer = toSignal(
    toObservable(this.params).pipe(
      switchMap(({ tenantId, today }) => tenantId
        ? this.firestoreService.searchDataWithMeta<AbsenceModel>(
          AbsenceCollection, [...getSystemQuery(tenantId), { key: 'toDate', operator: '>=', value: today }], 'toDate', 'asc',
        ).pipe(checkAnswer())
        : of(undefined))
    )
  );
  /** Current and future absences of this tenant; empty as well while loading and after a failure. */
  public readonly all = computed(() => this.answer()?.items ?? NO_ABSENCES);
  /**
   * Nothing is known yet: the app config is still on its way, no answer at all, or an empty cache that the server has
   * still to confirm (for some seconds).
   */
  public readonly isLoading = computed(() => {
    if (this.params().tenantId === '') return !!this.appStore.currentUser() && !this.appStore.isAppConfigSettled();
    return (this.answer()?.state ?? 'loading') === 'loading';
  });
  /** The query failed, or the server did not confirm an empty cache: an empty `all` does not mean that nobody is away. */
  public readonly loadFailed = computed(() => this.params().tenantId !== '' && this.answer()?.state === 'failed');

  constructor() {
    // an app left open overnight has to be right in the morning
    if (isPlatformBrowser(this.platformId)) {
      this.scheduleMidnight();
      inject(DestroyRef).onDestroy(() => clearTimeout(this.midnightTimer));
      merge(
        fromEvent(document, 'visibilitychange').pipe(filter(() => document.visibilityState === 'visible')),
        fromEvent(window, 'focus'),
      ).pipe(takeUntilDestroyed()).subscribe(() => this.refreshToday());
    }
  }

  public absenceOn(personKey: string | undefined, date: string): AbsenceModel | undefined {
    return absenceOn(this.all(), personKey, date);
  }

  public absencesBetween(personKey: string | undefined, from: string, to: string): AbsenceModel[] {
    return absencesBetween(this.all(), personKey, from, to);
  }

  /** The absence of today. */
  public current(personKey: string | undefined): AbsenceModel | undefined {
    return this.absenceOn(personKey, this.today());
  }

  /** The warning for a task; none for the signed-in person themself. */
  public forTask(assignee: AvatarInfo | undefined, dueDate: string): AbsenceModel | undefined {
    if (assignee?.modelType !== 'person') return undefined;
    if (assignee.key?.toLowerCase() === this.appStore.currentUser()?.personKey?.toLowerCase()) return undefined;
    return absenceForTask(this.all(), assignee.key, dueDate, this.today());
  }

  /** All absences of a person in this tenant, past ones included. */
  public listOfPerson(personKey: string): Observable<AbsenceModel[]> {
    if (!personKey) return of([]);
    return this.firestoreService.searchData<AbsenceModel>(
      AbsenceCollection, [...getSystemQuery(this.appStore.tenantId()), { key: 'personKey', operator: '==', value: personKey }],
      'toDate', 'asc');
  }

  /** `errorMessage` is the text of the one toast FirestoreService shows on failure; the caller shows none itself. */
  public async create(absence: AbsenceModel, errorMessage?: string): Promise<string | undefined> {
    return await this.firestoreService.createModel<AbsenceModel>(
      AbsenceCollection, this.withIndex(absence), undefined, errorMessage);
  }

  /** `errorMessage` as for create. */
  public async update(absence: AbsenceModel, errorMessage?: string): Promise<string | undefined> {
    return await this.firestoreService.updateModel<AbsenceModel>(
      AbsenceCollection, this.withIndex(absence), false, undefined, errorMessage);
  }

  /** Archives the absence and keeps its reason; `errorMessage` as for create. deleteModel changes what it gets, hence the clone. */
  public async delete(absence: AbsenceModel, errorMessage?: string): Promise<string | undefined> {
    return await this.firestoreService.deleteModel<AbsenceModel>(
      AbsenceCollection, structuredClone(absence), undefined, errorMessage);
  }

  private refreshToday(): void {
    this.currentDay.set(getTodayStr(DateFormat.StoreDate));
    // the timer stands still while the device sleeps, so it is set anew
    this.scheduleMidnight();
  }

  /** Wakes up at the next local midnight. A plain timer: the app is zoneless, so it does not count as pending work. */
  private scheduleMidnight(): void {
    clearTimeout(this.midnightTimer);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    this.midnightTimer = setTimeout(() => this.refreshToday(), midnight.getTime() - now.getTime());
  }

  private withIndex(absence: AbsenceModel): AbsenceModel {
    return { ...absence, index: getAbsenceIndex(absence) };
  }
}
