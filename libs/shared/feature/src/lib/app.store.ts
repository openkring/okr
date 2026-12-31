import { computed, effect, inject, linkedSignal, PLATFORM_ID, untracked } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { Title } from '@angular/platform-browser';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { captureMessage } from '@sentry/angular';
import { authState } from 'rxfire/auth';
import { combineLatest, from, map, of, takeUntil, tap, timer } from 'rxjs';
import { App } from '@capacitor/app';
import { Router } from '@angular/router';
import { signOut } from 'firebase/auth';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp, AUTH, clearStalledRestoreNote, ensureAppCheckToken, ENV, FIRESTORE, noteStalledExpiredRestore, usesLocalStorageOnlySession, wasStalledSessionDropped, wasStartupLookupAborted } from '@okr/shared-config';
import { AppConfigService, AppStoreMin, FirestoreService } from '@okr/shared-data-access';
import { AddressDirectoryCollection, AddressDirectoryModel, getAddressDirectoryKey, AvailableLanguages, CalEventCollection, CalEventModel, CategoryCollection, CategoryItemModel, CategoryListModel, DefaultLanguage, DefaultLanguageCode, GroupCollection, GroupModel, InvitationCollection, InvitationModel, NotificationSource, OrgCollection, OrgModel, PersonCollection, PersonModel, PrivacySettings, privacyUsageToAccessor, ResourceCollection, ResourceModel, ResourceModelName, stricterAccessor, TagCollection, TagModel, TaskCollection, TaskModel, UserCollection, UserModel, withoutMarketplaceItems } from '@okr/shared-models';
import { appLinkOrigins, auditActivity, type AuditActivity, type BadgePart, badgePartOf, flushAuditDeletes, isPiiRoute, isUserOfTenant, setActivityAuditor, countableInvitationsOf, die, getSystemQuery, hasRole, hiddenFieldsOf, isBadgeSourceLoaded, isInAppOn, indexBy, candidateInvitationsOf, pickForTenant, publicAppOrigin, replacePlaceholders, resolveAppOrigin, noteOpenedUrl, sortPersons, takeLaunchUrl, visibleGroups, withOfflineSnapshot } from '@okr/shared-util-core';
import { AlertService, AppNavigationService, armStartupStallCheck, clearSharedFiles, navigateByUrl, CURRENT_APP_VERSION, HelperVisibility, installHistoryQuotaRetry, installScrollDiagnostics, isBrowser, markStartup, dropExpiredSessionIdb, probeStoredSession, probeStoredSessionIdb, reportStartupTiming, StoredSessionState, VersionCheckService, resourceParams } from '@okr/shared-util-angular';

import { appConfigFrom, defaultGroupOf, defaultOrgOf } from './app-config.util';
import { BackgroundRefresh } from './background-refresh.util';
import { authPhase, isDegradedBoot, openBootGate, type BootState } from './boot-readiness.util';
import { I18nService } from '@okr/shared-i18n';

import { SessionService} from '@okr/session-data-access';
import { OfflineNoticeService } from './offline-notice.service';
import { AddressDirectoryService } from './address-directory.service';
import { InstallHintService } from './install-hint.service';
import { WakeWatchdogService } from './wake-watchdog.service';
import { DepartureNavigationService } from './departure-navigation.service';


/** Never throws: reading `sessionStorage` itself throws where site data is blocked. */
function sessionStorageOrUndefined(): Storage | undefined {
  try {
    return globalThis.sessionStorage ?? undefined;
  } catch {
    return undefined;
  }
}

const LOG_ACTIVITY_REGION = 'europe-west6';

/** Returning to the app re-reads the persons only when the loaded copy is at least this old. */
const PERSONS_MAX_AGE_ON_RETURN_MS = 60_000;
/** Opening the person list always wants fresh data; this only absorbs the load that has just run. */
const PERSONS_MAX_AGE_ON_OPEN_MS = 5_000;
/** After a wake the App Check token may have expired; wait this long for a new one before reading. */
const ATTEST_TIMEOUT_MS = 5_000;
/** How long a sign-in has to refuse a login of another tenant itself before the AppStore signs it out. */
const OTHER_TENANT_GRACE_MS = 3_000;

/**
 * Spec 1.228 §4.4: sends exports, prints, deletes and failed vault unlocks to `logActivity`, fire-and-forget —
 * a rejected call (validation, quota, offline) is dropped silently and never reaches the user or Sentry.
 */
function installActivityAuditor(tenantId: string): void {
  // Built on first use: the Firebase app is certain to exist by the time the user exports or deletes.
  let logActivity: ReturnType<typeof httpsCallable<AuditActivity & { tenantId: string; appVersion: string }, unknown>> | undefined;
  setActivityAuditor(a => {
    logActivity ??= httpsCallable(getFunctions(activeFirebaseApp(), LOG_ACTIVITY_REGION), 'logActivity');
    logActivity({ ...a, tenantId, appVersion: CURRENT_APP_VERSION }).catch(() => undefined);
  });
  window.addEventListener('beforeprint', () => {
    const route = location.pathname;
    auditActivity({ type: 'print', kind: 'print', route, pii: isPiiRoute(route) });
  });
  window.addEventListener('pagehide', () => flushAuditDeletes());
}

export type AppState = {
  tenantId: string;
  production: boolean;
  useEmulators: boolean;
  firebase: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    messagingSenderId: string;
    appId: string;
    measurementId: string;
  },
  services: {
    appcheckRecaptchaEnterpriseKey: string;
    gmapKey: string;
    imgixBaseUrl: string;
  };
  // Watchdog flag: set true when an authenticated user's UserModel hasn't loaded within
  // READINESS_TIMEOUT_MS, so navigation is unblocked instead of hanging on the spinner.
  readinessTimedOut: boolean;
  // Set true when auth itself never settled within READINESS_TIMEOUT_MS — see the second
  // watchdog in onInit. Unlike readinessTimedOut this does NOT unblock navigation.
  authRestoreTimedOut: boolean;
};

/**
 * Grace period for an authenticated user's UserModel to load before we stop blocking.
 *
 * Exported because a second gate needs the same number: `isFeatureEnabledGuard`
 * (`@okr/tenant-feature`) waits for `FeatureStore.settled`, which depends on `app-config` and
 * the `feature-rollout` listen — NEITHER of which the watchdog below can see (it arms only
 * while `authed && !isDataReady()`, and `isDataReady` reads `currentUserResource` and
 * `categoriesResource` only). That guard therefore carries its own timer of this length rather
 * than relying on `readinessTimedOut`. One constant, so the two gates cannot drift to different
 * grace periods.
 */
export const READINESS_TIMEOUT_MS = 10_000;

/** A resource whose value is the answer to its current params (not idle, loading or failed). */
function isLoadedStatus(status: string): boolean {
  return status === 'resolved' || status === 'reloading' || status === 'local';
}

const initialState: AppState = {
  tenantId: '',
  production: false,
  useEmulators: false,
  firebase: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: '',
    measurementId: ''
  },
  services: {
    appcheckRecaptchaEnterpriseKey: '',
    gmapKey: '',
    imgixBaseUrl: ''
  },
  readinessTimedOut: false,
  authRestoreTimedOut: false
};

export const AppStore = signalStore(
  { providedIn: 'root' },
  withState(initialState),
  withProps(() => ({
    appConfigService: inject(AppConfigService),
    firestoreService: inject(FirestoreService),
    addressDirectory: inject(AddressDirectoryService),
    firestore: inject(FIRESTORE),
    appVersionService: inject(VersionCheckService),
    auth: inject(AUTH),
    env: inject(ENV),
    fbUser: toSignal(authState(inject(AUTH))),
    appNavigationService: inject(AppNavigationService),
    platformId: inject(PLATFORM_ID),
    sessionService: inject(SessionService),
    i18nService: inject(I18nService),
    title: inject(Title)
  })),
  
  withProps((store) => ({
    currentUserResource: rxResource({
      // the resource will reload whenever the fbUser changes (login/logout).
      params: () => store.fbUser(),
      stream: () => {
        // Read the user's own doc BY DOCUMENT ID (== auth uid). The users security
        // rule grants self-read via `request.auth.uid == userId` (a get), but NOT via
        // a loginEmail list query: Firestore validates queries against their potential
        // result set, and a loginEmail filter doesn't constrain the document id, so the
        // self-read branch can never validate the list — only privileged users would
        // pass (via the isPrivileged() branch). Reading by uid works for every signed-in
        // user, including the 'registered' role.
        const uid = store.fbUser()?.uid;
        if (!uid) return of(undefined);
        // Offline cold start on iOS/Safari/Firefox (memory cache): seed from the last copy on
        // this device, or every store gated on currentUser stays empty (see `offline` skill).
        return store.firestoreService.readModel<UserModel>(UserCollection, uid).pipe(
          withOfflineSnapshot<UserModel | undefined>(`user.${uid}`));
      }
    }),
  })),

  // The persons are loaded once, and re-read in the background (refreshPersons) when the person list
  // opens or the user returns to the app, so changes made by others appear without a restart.
  // Gate and key: see the reference-data block below.
  withProps((store) => {
    const personsQuery = (tenantId: string) =>
      [PersonCollection, getSystemQuery(tenantId), 'lastName', 'asc'] as const;
    const personsRefresh: BackgroundRefresh<PersonModel> = new BackgroundRefresh<PersonModel>({
      read: async () => {
        const userKey = store.currentUserResource.value()?.okey;
        await ensureAppCheckToken(ATTEST_TIMEOUT_MS);
        const persons = await store.firestoreService.getDataFromServerStrict<PersonModel>(...personsQuery(store.tenantId()));
        if (store.currentUserResource.value()?.okey !== userKey) throw new Error('the user changed during the read');
        return persons;
      },
      current: () => personsResource.value() ?? [],
      apply: (persons) => personsResource.set(persons),
    });
    const personsResource = rxResource({
      params: resourceParams(() => ({
        userKey: store.currentUserResource.value()?.okey ?? '',
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        const generation = personsRefresh.loadStarted();
        if (!params.userKey || !params.tenantId) return of<PersonModel[]>([]);
        // Einmal laden statt Echtzeit-Abo: Referenzdaten ändern sich selten, und ein offener
        // Listener über 622 Dokumente kostet Deserialisierung und Listen-Round-Trips beim Start.
        // Nach eigenen Schreibzugriffen holt reloadPersons() neu, fremde Änderungen refreshPersons().
        return from(store.firestoreService.getDataOnce<PersonModel>(...personsQuery(params.tenantId)))
          .pipe(tap(() => personsRefresh.loadFinished(generation)));
      }
    });
    return { personsRefresh, personsResource };
  }),

  withProps((store) => ({
    // These collections are tenantRead-protected (rule: userExists() && belongsToTenant).
    // Gate them on the LOADED UserModel (currentUserResource), not merely on fbUser:
    // fbUser turns truthy the instant Firebase auth resolves, but the users/{uid} doc the
    // rule reads server-side may not have resolved yet. Firing the query in that window
    // (e.g. the auth-restore window on the public /welcome landing) is denied with
    // "Missing or insufficient permissions". currentUser being set proves users/{uid}
    // exists and resolved, so the rule's userExists()/belongsToTenant can pass.
    //
    // Schlüssel ist die IDENTITÄT des Benutzers, nicht das Objekt: `currentUserResource.value()`
    // stammt aus einem Firestore-Live-Stream und bekommt bei jeder Aktualisierung (Rollen,
    // Profil, Auth) eine neue Referenz. Als Objekt im Schlüssel liefen ALLE Referenzdaten-
    // Abfragen dieses Stores dabei komplett neu an — auf scs sind das u. a. 622 Personen und
    // eine Projektion über 3,167 Adressen pro Durchlauf. Siehe Befund B5 der
    // Dashboard-Performance-Spezifikation.
    orgsResource: rxResource({
      params: resourceParams(() => ({
        userKey: store.currentUserResource.value()?.okey ?? '',
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.userKey || !params.tenantId) return of([]);
        // Einmal laden statt Echtzeit-Abo: siehe personsResource oben. Nach eigenen
        // Schreibzugriffen holt reloadOrgs() neu.
        return from(store.firestoreService.getDataOnce<OrgModel>(
          OrgCollection, getSystemQuery(params.tenantId), 'name', 'asc'));
      }
    }),
    groupsResource: rxResource({
      params: resourceParams(() => ({
        userKey: store.currentUserResource.value()?.okey ?? '',
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.userKey || !params.tenantId) return of([]);
        return store.firestoreService.searchData<GroupModel>(GroupCollection, getSystemQuery(params.tenantId), 'name', 'asc');
      }
    }),
    resourcesResource: rxResource({
      params: resourceParams(() => ({
        userKey: store.currentUserResource.value()?.okey ?? '',
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.userKey || !params.tenantId) return of([]);
        // Einmal laden statt Echtzeit-Abo: siehe personsResource oben. Nach eigenen
        // Schreibzugriffen holt reloadResources() neu.
        // marketplace items (D11) belong to their listing, never to the club's resource lists
        return from(store.firestoreService.getDataOnce<ResourceModel>(
          ResourceCollection, getSystemQuery(params.tenantId), 'name', 'asc')).pipe(map(withoutMarketplaceItems));
      }
    }),
    tagsResource: rxResource({
      params: resourceParams(() => ({
        userKey: store.currentUserResource.value()?.okey ?? '',
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.userKey || !params.tenantId) return of([]);
        // Einmal laden statt Echtzeit-Abo: siehe personsResource oben. Nach eigenen
        // Schreibzugriffen holt reloadTags() neu.
        return from(store.firestoreService.getDataOnce<TagModel>(
          TagCollection, getSystemQuery(params.tenantId), 'tagModel', 'asc'));
      }
    }),
    // Open tasks assigned to the signed-in user — the single source of truth for the task half
    // of every notification badge (the main-menu badge and the PWA app-icon badge). It lives
    // here because those two writers sit in unrelated libs (cms/menu/feature and chat/feature)
    // and each computing its own count is exactly how they drifted apart: the menu counted
    // authored tasks the user could neither see nor complete, and the app-icon badge dropped
    // tasks entirely. `assignee` only — a notification means "you have something to do".
    openTasksResource: rxResource({
      params: resourceParams(() => ({
        personKey: store.currentUserResource.value()?.personKey,
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.personKey || !params.tenantId) return of({ items: [] as TaskModel[], fromCache: false, failed: false });
        const taskQuery = getSystemQuery(params.tenantId);
        taskQuery.push({ key: 'completionDate', operator: '==', value: '' });
        taskQuery.push({ key: 'assignee.key', operator: '==', value: params.personKey });
        // with metadata: a failed listener or a cache-only result is not the badge's count (I2)
        return store.firestoreService.searchDataWithMeta<TaskModel>(TaskCollection, taskQuery, 'dueDate', 'asc');
      }
    }),
    // Open invitations addressed to the signed-in user — the invitation half of every
    // notification badge, alongside openTasksResource. Same reason for living here: the two
    // badge writers (cms/menu/feature and chat/feature) must count the same thing.
    // Gated on personKey: the invitations collection requires an authenticated tenant user.
    openInvitationsResource: rxResource({
      params: resourceParams(() => ({
        personKey: store.currentUserResource.value()?.personKey,
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.personKey || !params.tenantId) return of({ items: [] as InvitationModel[], fromCache: false, failed: false });
        const invitationQuery = getSystemQuery(params.tenantId);
        invitationQuery.push({ key: 'inviteeKey', operator: '==', value: params.personKey });
        return store.firestoreService.searchDataWithMeta<InvitationModel>(InvitationCollection, invitationQuery, 'date', 'asc');
      }
    }),
  })),

  withProps((store) => ({
    // The events behind the open invitations, so the badge counts only invitations that can still
    // be answered (countableInvitationsOf: not cancelled, locked, over, archived or deleted —
    // spec 1.127 2.4). One live doc listener per caleventKey (readTenantModel, shared and cached by
    // FirestoreService); a member has only a handful of open invitations, so no `in` batching.
    // Keyed on the sorted, de-duplicated keys (value-compared by resourceParams), so a new
    // invitation snapshot with the same events does not re-open the listeners.
    // A missing doc (deleted event) reads as undefined and is stored as `null`; so does a read that
    // fails for good (FirestoreService settles a failed listener on undefined) — not counted.
    openInvitationEventsResource: rxResource({
      params: resourceParams(() => {
        const personKey = store.currentUserResource.value()?.personKey ?? '';
        const keys = candidateInvitationsOf(store.openInvitationsResource.value()?.items ?? [], personKey)
          .map(inv => inv.caleventKey)
          .filter((key): key is string => !!key);
        return { keys: [...new Set(keys)].sort(), tenantId: store.tenantId() };
      }),
      stream: ({params}) => {
        if (params.keys.length === 0 || !params.tenantId) return of(new Map<string, CalEventModel | null>());
        // readTenantModel = CalEventService.read (the invitations card reads the same way): an
        // archived or other-tenant event reads as undefined, too.
        return combineLatest(params.keys.map(key =>
          store.firestoreService.readTenantModel<CalEventModel>(CalEventCollection, key, params.tenantId).pipe(
            map(event => [key, event ?? null] as const)))
        ).pipe(map(entries => new Map<string, CalEventModel | null>(entries)));
      }
    }),
  })),

  withProps((store) => ({
    // The last resolved event map, held while the next one loads (1.127 final review M2): a new or
    // answered invitation changes the keys, the resource then reads undefined until every listener
    // has emitted, and without this every keyed invitation would count 0 for that moment (badge
    // flicker). A key missing from the held map still counts 0 (countableInvitationsOf), so the
    // count can be too low while loading, never too high. A failed resource reads as empty.
    openInvitationEvents: linkedSignal<Map<string, CalEventModel | null> | undefined, Map<string, CalEventModel | null>>({
      source: () => {
        const events = store.openInvitationEventsResource;
        if (events.hasValue()) return events.value();
        return events.status() === 'error' ? new Map<string, CalEventModel | null>() : undefined;
      },
      computation: (next, previous) => next ?? previous?.value ?? new Map<string, CalEventModel | null>(),
    }),
  })),

  withProps((store) => ({
    categoriesResource: rxResource({
      params: resourceParams(() => ({
        fbUserUid: store.fbUser()?.uid ?? '',
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.fbUserUid || !params.tenantId) return of([]);
        // Einmal laden statt Echtzeit-Abo: siehe personsResource oben. Nach eigenen
        // Schreibzugriffen holt reloadCategories() neu.
        return from(store.firestoreService.getDataOnce<CategoryListModel>(
          CategoryCollection, getSystemQuery(params.tenantId), 'name', 'asc'));
      }
    }),
    // Deliberately NOT gated on fbUser, unlike the tenantRead-protected collections above:
    // `app-config/{tenant}` is world-readable (firestore.rules: `allow read: if true`), so
    // waiting for auth to settle only serialized this read behind the auth-restore round
    // trip for no security benefit — and left anonymous visitors on the public welcome/login
    // routes rendering the AppConfig class defaults (no tenant appName, logoUrl or theme)
    // because fbUser stays null for them and the stream never fired. Keyed on tenantId
    // alone, it starts at bootstrap and runs in parallel with auth restore.
    appConfigResource: rxResource({
      params: resourceParams(() => ({
        tenantId: store.tenantId()
      })),
      stream: ({params}) => {
        if (!params.tenantId) return of(undefined);
        return store.appConfigService.read(params.tenantId).pipe(
          withOfflineSnapshot(`appConfig.${params.tenantId}`));
      }
    })
  })),

  withComputed((state) => {
    /** Without the role 'registered' there is nothing to count, by design: a true 0. */
    const nothingToCount: BadgePart = { count: 0, isReady: true };
    // count and ready of a badge part come from one place, so they can never use different sources
    const taskBadge = computed((): BadgePart => {
      // the dashboard cards need 'registered'; the badge must not count what they hide
      const currentUser = state.currentUserResource.value();
      if (!hasRole('registered', currentUser)) return nothingToCount;
      const tasks = state.openTasksResource.value();
      return badgePartOf((tasks?.items ?? []).length, isBadgeSourceLoaded(state.openTasksResource.status(), tasks), currentUser, 'task');
    });
    const invitationBadge = computed((): BadgePart => {
      const currentUser = state.currentUserResource.value();
      const personKey = currentUser?.personKey;
      if (!hasRole('registered', currentUser) || !personKey) return nothingToCount;
      const invitations = state.openInvitationsResource.value();
      const count = countableInvitationsOf(invitations?.items ?? [], personKey, state.openInvitationEvents()).length;
      const isLoaded = isBadgeSourceLoaded(state.openInvitationsResource.status(), invitations)
        && isLoadedStatus(state.openInvitationEventsResource.status());
      return badgePartOf(count, isLoaded, currentUser, 'invitation');
    });
    return {
      currentUser: computed(() => state.currentUserResource.value()),
      // Ordered by the signed-in user's personSortCriteria preference. The Firestore query orders by
      // lastName; re-sorting here (the full set is in memory anyway) is what makes the profile setting
      // take effect — every person list derives from this computed. currentUserResource is a live
      // stream, so saving a new criterion re-orders the lists immediately.
      allPersons: computed(() => sortPersons(
        state.personsResource.value() ?? [],
        state.currentUserResource.value()?.personSortCriteria,
        state.currentUserResource.value()?.nameDisplay)),
      allOrgs: computed(() => state.orgsResource.value() ?? []),
      personsMap: computed(() => indexBy(state.personsResource.value() ?? [], p => p.okey)),
      orgsMap: computed(() => indexBy(state.orgsResource.value() ?? [], o => o.okey)),
      groupsMap: computed(() => indexBy(state.groupsResource.value() ?? [], g => g.okey)),
      resourcesMap: computed(() => indexBy(state.resourcesResource.value() ?? [], r => r.okey)),
      /**
       * Die gefuehrten Gruppen des Mandanten — ohne die Ad-hoc-Chats (`kind: 'chat'`),
       * die zwar in derselben Collection liegen, aber nur in der Chatliste vorkommen.
       * `kind ?? 'group'`, weil bestehende Dokumente das Feld nicht tragen.
       */
      allGroups: computed(() => visibleGroups((state.groupsResource.value() ?? [])
        .filter((g: GroupModel) => (g.kind ?? 'group') === 'group'), state.tenantId())),
      /**
       * Gruppen UND Ad-hoc-Chats, also der rohe Bestand. Nur fuer den Chat: der
       * Mandantenfilter (`filterRoomsOfTenant`) loest Raeume ueber Gruppenschluessel und
       * Alias auf und braucht die Chats darin. Fuer jede Gruppenoberflaeche `allGroups()`.
       */
      allGroupsAndChats: computed(() => state.groupsResource.value() ?? []),
      allResources: computed(() => state.resourcesResource.value() ?? []),
      allTags: computed(() => state.tagsResource.value() ?? []),
      allCategories: computed(() => state.categoriesResource.value() ?? []),
      /**
       * Number of open tasks assigned to the signed-in user — the task half of every badge, so 0
       * while the member has tasks switched off in-app (spec 1.241 §9). Lists and cards use their
       * own queries and keep showing the tasks.
       */
      openTaskCount: computed(() => taskBadge().count),
      /**
       * Number of invitations the signed-in person can still answer — the invitation half of every
       * badge (countableInvitationsOf, the same rule as the dashboard invitations card and the
       * invitation push gate). While the events load, the last resolved map is held
       * (openInvitationEvents); an invitation WITH a caleventKey that is not in it counts 0 until
       * its event is known: the badge may briefly show too few, never a transient too-high number.
       * 0 while the member has invitations switched off in-app, like openTaskCount.
       */
      openInvitationCount: computed(() => invitationBadge().count),
      /**
       * True once openTaskCount is the real count, not a 0 that only means «not loaded yet»
       * (spec 1.127 N1: the server ledger and the native badge take a part only once loaded).
       * Explicit status, not `value !== undefined`. Without role 'registered', or with the source
       * switched off in-app, the count is 0 by design, so it counts as loaded. A failed listener
       * (FirestoreService settles it on an empty result) and a from-cache-only snapshot (offline
       * cold start) are NOT loaded (isBadgeSourceLoaded): never write a maybe-too-low part.
       */
      openTaskCountLoaded: computed(() => taskBadge().isReady),
      /**
       * True once openInvitationCount is the real count: the invitations AND the events behind
       * them have loaded (while the events load, a keyed invitation counts 0, which is too low).
       * Same rules as openTaskCountLoaded.
       */
      openInvitationCountLoaded: computed(() => invitationBadge().isReady),
      appConfig: computed(() => appConfigFrom(state.tenantId(), state.appConfigResource.value())),
    };
  }),

  withComputed((state) => ({
    defaultOrg: computed(() => defaultOrgOf(state.orgsMap(), state.appConfig().ownerOrgId, state.tenantId())),
    // set only when the tenant's default is a group: new memberships propose it instead of defaultOrg
    defaultGroup: computed(() => defaultGroupOf(state.orgsMap(), state.groupsMap(), state.appConfig().ownerOrgId)),
    defaultResource: computed(() => state.allResources().find((resource: ResourceModel) => resource.okey === state.appConfig().defaultResourceId)),
    // Codes this tenant exposes in the language switcher. appConfig() re-applies the class
    // default, so this is normally populated; coalesce empty → all for safety.
    enabledLanguageCodes: computed(() => {
      const configured = state.appConfig().enabledLanguages;
      return configured && configured.length > 0 ? configured : AvailableLanguages;
    }),
    privacySettings: computed(() => {
        return {
          showName: state.appConfig().showName,
          showDateOfBirth: state.appConfig().showDateOfBirth,
          showDateOfDeath: state.appConfig().showDateOfDeath,
          showEmail: state.appConfig().showEmail,
          showPhone: state.appConfig().showPhone,
          showPostalAddress: state.appConfig().showPostalAddress,
          showIban: state.appConfig().showIban,
          showGender: state.appConfig().showGender,
          showTaxId: state.appConfig().showTaxId,
          showBexioId: state.appConfig().showBexioId,
          showTags: state.appConfig().showTags,
          showNotes: state.appConfig().showNotes,
          showMemberships: state.appConfig().showMemberships,
          showOwnerships: state.appConfig().showOwnerships,
          showComments: state.appConfig().showComments,
          showDocuments: state.appConfig().showDocuments
        } as PrivacySettings;
      }
    ),
    /**
     * Origin for links other people open (video links in chat bodies, copied links): the page's
     * own origin on the web, else the tenant's public app origin — native builds run on
     * `capacitor://localhost` / `https://localhost`, which nobody else can open.
     */
    appOrigin: computed(() => resolveAppOrigin(
      publicAppOrigin(state.appConfig().appDomain, state.tenantId()), globalThis.location?.origin)),
    /** Origins an incoming app link may carry: the link origin, the public origin and the page's own. */
    appLinkOrigins: computed(() => appLinkOrigins(
      publicAppOrigin(state.appConfig().appDomain, state.tenantId()), globalThis.location?.origin)),
    // environment can be called directly on appStore:
    // e.g.  appStore.firebase.apiKey()
    // e.g. appStore.tenantId()
  })),

  withComputed((state) => ({
    currentPerson: computed(() => state.allPersons().find((person: PersonModel) => person.okey === state.currentUser()?.personKey)),

    isAuthenticated: computed(() => state.fbUser() !== null && state.fbUser() !== undefined),
    firebaseUid: computed(() => state.fbUser()?.uid ?? undefined),
    loginEmail: computed(() => state.fbUser()?.email ?? undefined),
    roles: computed(() => state.currentUser()?.roles ?? []),
    // System reference data (categories) is read synchronously via getCategory(). True once
    // the resource has settled (loaded or errored), so the app never hangs on a failed load.
    // Note: rendering before readiness is tolerated — getCategory degrades to an empty
    // category until the stream emits (the watchdog can open navigation without data).
    areCategoriesReady: computed(() => !state.categoriesResource.isLoading()),
    // True once the app-config read has SETTLED — resolved, errored, or served locally —
    // as opposed to still idle/loading/reloading. The one and only definition of that
    // question; read it instead of re-deriving the status triple at each call site.
    //
    // NOT here for access: `appConfigResource` is a `withProps` member and therefore already
    // public (only `_`-prefixed members are hidden from the store's type), and consumers did
    // read `.status()` directly. This exists for SINGLE-SOURCING — the alternative was a second
    // hand-maintained copy of "which ResourceStatus values count as settled" in `FeatureStore`,
    // and two copies drifting apart is the bug class this signal was introduced to fix.
    //
    // Why a status check and not a value check: `appConfig()` is NEVER nullish (it always
    // returns a complete config, see `appConfigFrom` in app-config.util.ts), and an absent
    // `enabledFeatures` reads as `undefined` both while loading AND on a legacy doc that
    // genuinely has no such field — where `undefined` means "every non-internal block"
    // (D-BB-10). Only the resource's own status separates the two. Consumers:
    // `FeatureStore.settled` (holds the feature route gate until the effective set is real)
    // and `FeaturePicker`'s one-shot seed.
    isAppConfigSettled: computed(() => {
      const status = state.appConfigResource.status();
      return status === 'resolved' || status === 'error' || status === 'local';
    }),
    // True once the auth state is settled: either logged out (fbUser === null) or
    // logged in with the UserModel loaded. Undefined fbUser (auth still restoring) or
    // a set fbUser without currentUser yet (post-login load window) → not ready.
    isUserSessionReady: computed(() => {
      const fbUser = state.fbUser();
      if (fbUser === null) return true;
      return !!fbUser && !!state.currentUser();
    }),
    // The data-driven readiness (excludes the timeout fallback so the watchdog can depend
    // on it without a feedback loop). Logged-out users are ready immediately. For an
    // authenticated user it is ready when the UserModel AND categories have loaded, OR
    // when the user-doc read has settled WITHOUT yielding a model (doc missing / read
    // denied) — in that broken-session case we stop blocking rather than hang forever.
    isDataReady: computed(() => {
      const fbUser = state.fbUser();
      if (fbUser === null) return true;
      if (!fbUser) return false; // auth still restoring
      if (state.currentUser()) return !state.categoriesResource.isLoading();
      // authenticated but no UserModel: ready only once the read has definitively settled
      return !state.currentUserResource.isLoading();
    }),
    showDebugInfo: computed(() => state.currentUser()?.showDebugInfo ?? state.appConfig().showDebugInfo ?? false),
    // Nur Rollen (currentUser) und App-Konfiguration entscheiden über Routen und Sichtbarkeit —
    // darauf muss der Ready-Gate warten. Nachschlagedaten (persons, orgs, resources, tags) nicht:
    // die Seite rendert, die Namen erscheinen Sekundenbruchteile später. Siehe
    // planning/specs/2026-08-31-appstore-reference-data-design.md, §3.2.
    // Folge: getPerson() & Co. liefern kurzzeitig undefined im Sinne von "noch nicht geladen"
    // statt "nicht gefunden". Beide Fälle waren schon immer undefined, der Typ ändert sich nicht.
    isLoading: computed(() => state.currentUserResource.isLoading() || state.appConfigResource.isLoading()),
    // Die Nachschlagedaten (persons, orgs, resources, tags) sind vollständig geladen. NICHT mit
    // isLoading verwechseln: das ist der isDataReady-Gate (Rollen + App-Konfiguration) und wartet
    // bewusst NICHT auf Nachschlagedaten. Wer eine Auswahlliste oder ein Diagramm erst zeigen will,
    // wenn die Namen da sind, fragt diese Eigenschaft — sonst rendert er kurz eine leere Liste.
    isReferenceDataLoading: computed(() => state.personsResource.isLoading() || state.orgsResource.isLoading() ||
        state.resourcesResource.isLoading() || state.tagsResource.isLoading()),
  })),

  withComputed((store) => ({
    // The single source of truth for "may feature routes activate". Used both by the
    // app-ready route guard and by the root spinner overlay. Ready when the data is
    // ready, or when the readiness watchdog has timed out (so a perpetually-loading
    // users/{uid} read never strands the user on the spinner). NOTE: this is intentionally
    // a gate on NAVIGATION (via the guard), never on the presence of <ion-router-outlet>
    // in the DOM — destroying the outlet mid-transition crashes Ionic's StackController
    // ("can't access property 'commit'").
    isAppReady: computed(() => store.isDataReady() || store.readinessTimedOut()),
    // The three ways a boot can stall long enough that the user deserves an explanation and a
    // way out, instead of a spinner that never ends (decided in isDegradedBoot):
    //
    //   1. Authenticated, but the UserModel never loaded and the readiness watchdog has since
    //      fired — the users/{uid} read stalled rather than returning. In practice a slow or
    //      blocked network (e.g. Firefox under strict tracking protection forcing long-polling).
    //   1b. Authenticated, and the users/{uid} read RETURNED without a UserModel (missing doc,
    //      denied read, corrupted local cache). isDataReady lets navigation through for it, but
    //      without a UserModel the user is treated as a visitor and isUserSessionReady keeps the
    //      menu on its spinner forever — so it gets the panel too (2026-10-07).
    //   2. Auth never settled at all — fbUser is still undefined, i.e. onAuthStateChanged has
    //      not emitted even once. This window used to have NO upper bound whatsoever: the
    //      readiness watchdog arms only while `authed` is true, and during auth restore it is
    //      false, so isAppReady stayed false forever and only a reload helped. It is deliberately
    //      NOT unblocked the way case 1 is — letting navigation through while auth is unknown
    //      would run the role guards against an apparently-anonymous user and bounce a
    //      signed-in one to the login page. Offering the reload is the honest exit.
    //
    // All are self-healing: if the pending read or the auth restore finally resolves, the
    // underlying signal changes and this flips back to false.
    isDegradedSession: computed(() => isDegradedBoot({
      phase: authPhase(store.fbUser()),
      hasCurrentUser: !!store.currentUser(),
      userReadSettled: !store.currentUserResource.isLoading(),
      categoriesLoading: store.categoriesResource.isLoading(),
      readinessTimedOut: store.readinessTimedOut(),
      authRestoreTimedOut: store.authRestoreTimedOut(),
    })),
  })),

  withMethods((store) => {
    return {
      /**
       * Whether the signed-in member wants signals of this source in the app: its push and its part
       * of the badge (spec 1.241). True without a user, so that nothing is switched off while the
       * user document loads.
       */
      isInAppOn(source: NotificationSource): boolean {
        const currentUser = store.currentUser();
        return !currentUser || isInAppOn(currentUser, source);
      },

      getPerson(key: string): PersonModel | undefined {
        if (!key) return undefined;
        return store.personsMap().get(key);
      },

      /**
       * The address-directory projection doc of a parent (spec 1.19 Phase 4) —
       * the registered-visible contact data (favEmail/favPhone/entries) that
       * replaces the stripped person/org fav* fields.
       *
       * The directory is read on demand, not at startup: an entry nobody asked for yet returns undefined and is
       * requested. That is fine in a template or computed, which fills in by itself. Code that runs once
       * (a click, an export, a mailing) must `await loadDirectory(...)` first, or it misses the contact data.
       * @param parentKey 'person.<okey>' or 'org.<okey>'
       */
      getDirectoryEntry(parentKey: string): AddressDirectoryModel | undefined {
        return store.addressDirectory.get(parentKey);
      },

      /**
       * Resolves once the directory entries are there for `getDirectoryEntry`. Never rejects.
       * @param parentKeys 'person.<okey>' or 'org.<okey>'; without it the whole directory (exports, mailings)
       */
      loadDirectory(parentKeys?: string[]): Promise<void> {
        return store.addressDirectory.load(parentKeys);
      },

      getPersonByAttribute(attributeName: string, attributeValue: string): PersonModel | undefined {
        if (!attributeName || !attributeValue) return undefined;
        return store.allPersons()?.find(p => p[attributeName as keyof PersonModel] === attributeValue);
      },

      /**
       * Return effective PrivacySettings for a specific person, combining the app-level defaults
       * with the person's own UserModel privacy preferences (if available).
       * For each overridable field the stricter of the two accessors wins — the person's data is
       * shown only if both the tenant policy AND the person's own wish allow it.
       * Fields that the user cannot override (showGender, showTaxId, etc.) always use the app default.
       * @param person the PersonModel of the person being viewed (not the current user). The
       *   usage* privacy preferences live on the person (tenant-readable), so this works for
       *   all viewers, not just privileged ones who can read the users collection.
       */
      getPersonPrivacySettings(person?: PersonModel): PrivacySettings {
        const defaults = store.privacySettings();
        if (!person) return defaults;
        return {
          ...defaults,
          showName:          stricterAccessor(defaults.showName,          privacyUsageToAccessor(person.usageName)),
          showDateOfBirth:   stricterAccessor(defaults.showDateOfBirth,   privacyUsageToAccessor(person.usageDateOfBirth)),
          showEmail:         stricterAccessor(defaults.showEmail,         privacyUsageToAccessor(person.usageEmail)),
          showPhone:         stricterAccessor(defaults.showPhone,         privacyUsageToAccessor(person.usagePhone)),
          showPostalAddress: stricterAccessor(defaults.showPostalAddress, privacyUsageToAccessor(person.usagePostalAddress)),
        };
      },
      getOrg(key: string) {
        if (!key) return undefined;
        return store.orgsMap().get(key);
      },

      getOrgByAttribute(attributeName: string, attributeValue: string): OrgModel | undefined {
        if (!attributeName || !attributeValue) return undefined;
        return store.allOrgs()?.find(p => p[attributeName as keyof OrgModel] === attributeValue);
      },

      getGroup(key: string) {
        if (!key) return undefined;
        return store.groupsMap().get(key);
      },
      getResource(key: string) {
        if (!key) return undefined;
        return store.resourcesMap().get(key);
      },

      replacePlaceholders(text: string): string {
        const context = {
          tenantId: store.tenantId(),
          appDomain: store.appConfig().appDomain,
          appVersion: store.appVersionService.getCurrentVersion(),
          appName: store.appConfig().appName
        }
        return replacePlaceholders(text, context);
      },

      /**
       * Returns the configured tags for a given model type from firestore collection 'tags'.
       * The search is by attribute 'tagModel'. That means that the tags can be configured per model type and per tenant.
       *
       * Most definitions are shared fleet-wide via the `'system'` sentinel, so a tenant that
       * has never diverged needs no entry of its own. A tenant that DOES diverge gets a
       * copy-on-write fork, and a fork cannot detach itself from a `'system'` document — so
       * two documents can match here. `pickForTenant` applies the precedence (own beats
       * shared); the old `[0]` returned whichever one Firestore happened to list first.
       * @param modelType 
       * @returns 
       */
      getTags(modelType: string): string {
        if (!modelType) return '';
        const tagModels = store.allTags().filter((tag: TagModel) => tag.tagModel === modelType);
        return pickForTenant(tagModels, store.tenantId())?.tags ?? '';
      },

      /** The fields of a model (`person`, `resource.rboat`, …) this tenant has hidden; see `MODEL_FIELDS`. */
      hiddenFields(modelKey: string): ReadonlySet<string> {
        return hiddenFieldsOf(modelKey, store.appConfig().modelFields);
      },

      getCategory(categoryName?: string): CategoryListModel {
        if (!categoryName) { die('AppStore.getCategory: categoryName is mandatory.'); }
        // Own-before-shared, for the same reason as getTags above.
        const cat = pickForTenant(store.allCategories().filter(c => c.name === categoryName), store.tenantId());
        if (cat) return cat;
        // The app-ready watchdog opens navigation after READINESS_TIMEOUT_MS even when the
        // categories resource never loaded (hung/failed Firestore read), so render-path callers
        // can reach this with an empty allCategories(). Degrade to an empty category instead of
        // crashing the page — computeds re-evaluate once the stream emits. A name missing from
        // LOADED categories is real misconfiguration: report it, but still keep the page alive.
        if (store.allCategories().length > 0) {
          captureMessage(`AppStore.getCategory: category ${categoryName} not found.`, { level: 'warning' });
        }
        return new CategoryListModel(store.tenantId());
      },

      tryGetCategory(categoryName?: string): CategoryListModel | undefined {
        if (!categoryName) return undefined;
        return pickForTenant((store.allCategories() ?? []).filter(cat => cat.name === categoryName), store.tenantId());
      },

      getCategoryItem(categoryName?: string, itemName?: string): CategoryItemModel | undefined {
        if (!categoryName || !itemName) return undefined;
        const cat = this.getCategory(categoryName);
        return cat ? cat.items.find(i => i.name === itemName) : undefined;
      },

      getCategoryItemByAbbreviation(categoryName?: string, abbreviation?: string): CategoryItemModel | undefined {
        if (!categoryName || !abbreviation) return undefined;
        const cat = this.getCategory(categoryName);
        return cat ? cat.items.find(i => i.abbreviation === abbreviation) : undefined;
      },

      getCategoryIcon(categoryName?: string, itemName?: string): string {
        return this.getCategoryItem(categoryName, itemName)?.icon ?? '';
      },

      /**
       * Nachladen der einmalig geladenen Referenzdaten. Aufzurufen, nachdem die App SELBST in die
       * jeweilige Collection geschrieben hat — fremde Änderungen erscheinen erst beim nächsten
       * Laden der App (Personen früher: siehe refreshPersons). Siehe planning/specs/2026-08-31-appstore-reference-data-design.md, §3.3.
       */
      reloadPersons(): void {
        // A background read still running may predate the own write. Only when a reload really starts:
        // during the first load reload() does nothing, and that load must still count as finished.
        if (store.personsResource.reload()) store.personsRefresh.loadStarted();
      },
      /** Re-reads the persons in the background (no spinner), so changes made by others appear. */
      refreshPersons(): Promise<void> { return store.personsRefresh.refresh(PERSONS_MAX_AGE_ON_OPEN_MS); },
      reloadOrgs(): void { store.orgsResource.reload(); },
      reloadResources(): void { store.resourcesResource.reload(); },
      reloadTags(): void { store.tagsResource.reload(); },
      reloadCategories(): void { store.categoriesResource.reload(); },

      /**
       * Reads ONE parent's address-directory doc from the server (cache only when offline) and patches it
       * into the loaded directory. For a check that must not trust the load-once copy, which is stale for
       * any entry rebuilt since. Falls back to the loaded entry when the read gives nothing.
       * @param parentKey 'person.<okey>' or 'org.<okey>'
       */
      async readDirectoryEntry(parentKey: string): Promise<AddressDirectoryModel | undefined> {
        const tenantId = store.tenantId();
        if (!parentKey || !tenantId) return undefined;
        const entry = await store.firestoreService.readModelOnce<AddressDirectoryModel>(
          AddressDirectoryCollection, getAddressDirectoryKey(tenantId, parentKey));
        if (!entry) return store.addressDirectory.get(parentKey);
        store.addressDirectory.patch(entry);
        return entry;
      },

      /**
       * Follows ONE parent's address-directory doc after the app wrote to its addresses.
       * The projection is rebuilt by the onAddressChange Cloud Function seconds AFTER the
       * address write (once per changed address), so a read issued right
       * after the write gets the old state and the lists stay stale until the next app start.
       * Instead, listen to that single doc for a short window and patch every snapshot into
       * the loaded directory — no full reload, and the load-once contract for the rest stays.
       * @param parentKey 'person.<okey>' or 'org.<okey>'
       * @param windowMs how long to follow the doc (covers the CF's cold start)
       */
      watchDirectoryEntry(parentKey: string, windowMs = 30_000): void {
        const tenantId = store.tenantId();
        if (!parentKey || !tenantId) return;
        store.firestoreService.readModel<AddressDirectoryModel>(
          AddressDirectoryCollection, getAddressDirectoryKey(tenantId, parentKey))
          .pipe(takeUntil(timer(windowMs)))
          .subscribe(entry => {
            // undefined = doc not written yet (or read failed): keep what is loaded
            if (entry) store.addressDirectory.patch(entry);
          });
      },

      /**
       * This returns the name of the default icon for a given ModelType.
       * For most ModelTypes, this is the icon defined in categories model_type.
       * For most Resources, it is the icon defined in categories resource_type.
       * For rowing boats (resource_type = 'rboat'), it is the icon defined in categories rboat_type and the subType.
       * @param modelType
       * @param type
       * @param subType
       * @returns the name of the default icon (without path and without file extension)
       */
      getDefaultIcon(modelType?: string, type?: string, subType?: string): string {
        if (!modelType) return 'other';
        if (modelType === ResourceModelName && type && type.length) {
            if (type === 'rboat' && subType && subType?.length) { 
              return this.getCategoryIcon('rboat_type', subType);
            } else {
              return this.getCategoryIcon('resource_type', type);
            }
        } else {
          return this.getCategoryIcon('model_type', modelType);
        }
      },
    }
  }),

  withHooks({
    onInit(store) {
      // exports a share left in the native cache when the app was closed right after it
      void clearSharedFiles();
      patchState(store, {
        tenantId: store.env.tenantId,
        production: store.env.production,
        useEmulators: store.env.useEmulators,
        firebase: store.env.firebase,
        services: store.env.services
      });

      if (!isBrowser(store.platformId)) return;

      // Spec 1.228 §4.4: report exports, prints, deletes and vault failures (never blocks the user's action).
      installActivityAuditor(store.env.tenantId);

      // Repeats a navigation WebKit refused because an embedded page used up the history budget (KRING-1N).
      installHistoryQuotaRetry(inject(Router));

      // Persistent "no connection" toast while offline (see offline-notice.service.ts).
      inject(OfflineNoticeService).start();
      // Reloads the app when it is stuck after the device slept (see wake-watchdog.service.ts).
      inject(WakeWatchdogService).start();
      // Spec 1.158: jumps to the Notfall page when the user's Logbuch trip opens (see departure-navigation.service.ts).
      inject(DepartureNavigationService).start(store.currentUser);
      // Spec 1.99 A2: suggests installing the app, in a browser tab only (see install-hint.service.ts).
      inject(InstallHintService).start(store.currentUser);

      // Scroll-freeze instrumentation. Must be armed BEFORE a freeze: the decisive reading is a
      // capture-phase wheel counter on `window`, which a console snippet pasted afterwards cannot
      // provide. See scroll-diagnostics.ts for what the 2026-10-01 live session already ruled out.
      installScrollDiagnostics();

      // TEMPORARY startup instrumentation (remove after slow-startup investigation).
      // Marks the auth/data boundaries; reportStartupTiming ships the gaps to Sentry.
      //
      // The two session-restore marks exist because SCS-AZ could not say WHY the restore hung:
      // the gate said `session-restore` and the marks stopped at `bootstrap:call`. `session:stored`
      // names what the browser had to restore from (nothing / a valid token / an expired one, i.e.
      // a mandatory token round-trip / storage we could not read at all), and `session:ready` fires
      // when the SDK settles — including for a signed-OUT user, which the `fbUser` mark below
      // cannot show because it only fires on a truthy user. A stall with `session:stored` but no
      // `session:ready` is an SDK/network hang; one with neither is the storage read itself.
      // Labels avoid the word "auth" on purpose: Sentry's scrubber nulls any extra containing it.
      const storedSession = probeStoredSession(store.env.firebase.apiKey);
      markStartup(`session:stored:${storedSession}`);
      if (wasStalledSessionDropped()) markStartup('session:dropped-after-stall');
      // On the IndexedDB-first path (Chromium) the session lives in IndexedDB, so the localStorage
      // reading above is `none` for every signed-in user. `session:idb:*` is the real reading
      // there; its absence in a stall report means the IndexedDB read itself hung.
      // Kept for the restore watchdog below: still undefined when it fires means the read hung.
      let idbSession: StoredSessionState | undefined;
      if (!usesLocalStorageOnlySession()) {
        void probeStoredSessionIdb(store.env.firebase.apiKey).then(state => {
          idbSession = state;
          markStartup(`session:idb:${state}`);
        });
      }
      // `session:lookup-timeout`: the account check was cut off after 5 s and the restore went on with
      // the stored login (KRING-15). The watchdog below sets it too, should the abort not end the hang.
      const markLookupTimeout = () => { if (wasStartupLookupAborted()) markStartup('session:lookup-timeout'); };
      void store.auth.authStateReady().then(() => { markLookupTimeout(); markStartup('session:ready'); });

      // the address directory belongs to the LOADED user (see personsResource); nothing is read here
      effect(() => {
        const userKey = store.currentUser()?.okey ?? '';
        const tenantId = store.tenantId();
        untracked(() => store.addressDirectory.setOwner(userKey, tenantId));
      });
      // A login of another tenant (its users/{uid}.tenants lacks this app's tenant): the rules deny it every read
      // here, so the app would run empty without a word (2026-12-22: an scs login in the bkg app for 2+ hours,
      // its Strecke upload denied). AuthService.login refuses it up front; this catches a session restored from
      // before that check, and any sign-in path that skipped it. Signed out, told why, sent to the login.
      const alertService = inject(AlertService);
      const router = inject(Router);
      let refusedUid: string | undefined;
      effect(() => {
        const user = store.currentUser();
        if (!user || isUserOfTenant(user, store.env.tenantId) || refusedUid === user.okey) return;
        refusedUid = user.okey;
        untracked(() => void (async () => {
          // A password sign-in checks the tenant itself (AuthService.refuseLoginOfOtherTenant), reading the same
          // user at the same moment. Give it time to refuse and explain; this is only for what it did not catch (KRING-14).
          await new Promise(resolve => setTimeout(resolve, OTHER_TENANT_GRACE_MS));
          if (store.auth.currentUser?.uid !== user.okey) {
            refusedUid = undefined;   // the next attempt is checked again
            return;
          }
          // no extra named "auth…": Sentry's scrubber nulls it
          captureMessage('AppStore: signed out a login of another tenant', {
            level: 'warning',
            extra: { uid: user.okey, userTenants: (user.tenants ?? []).join(','), appTenant: store.env.tenantId },
          });
          await signOut(store.auth).catch(() => undefined);
          const message = await store.i18nService.translateOnce('@auth/data-access.login.wrongTenant');
          if (message) await alertService.showToast(message);
          await navigateByUrl(router, '/auth/login');
        })());
      });
      effect(() => { if (store.fbUser()) markStartup('fbUser'); });
      effect(() => { if (store.currentUser()) markStartup('user:loaded'); });
      effect(() => { if (store.isDataReady()) markStartup('data-ready'); });
      effect(() => {
        if (store.isAppReady()) {
          markStartup('app-ready');
          reportStartupTiming(store.isDataReady() ? 'data-ready' : 'watchdog');
        }
      });

      // Document title: ALWAYS the organisation name, never the current page. It is what the
      // browser tab and the installed PWA window show, so a page title there ("Aktivitäts-
      // Übersicht") tells the user nothing about which tenant app they are looking at. The CMS
      // page components used to overwrite it per page; they no longer do. appName is '' until
      // the config resource resolves, so the index.html title stands until then.
      effect(() => {
        const appName = store.appConfig().appName;
        if (appName.length > 0) store.title.setTitle(appName);
      });

      // Active UI language. Applies the signed-in user's saved preference (userLanguage); before
      // login, and for users without a saved pref, the app language is the default (German), NOT
      // the browser language. The browser seed used to win here, which meant an English or French
      // browser met the login and password-reset screens in a language the tenant never chose —
      // and the UI then switched to German the moment the user signed in. currentUser is a LIVE
      // Firestore stream, so this effect also handles apply-on-save: saving a new language in the
      // profile re-emits the user doc here and switches the UI immediately (Transloco
      // reRenderOnLangChange). AvailableLanguages is index-aligned with the Language enum
      // (GE=0 → 'de', …). A tenant that disabled the default still gets a language it enabled:
      // setActiveLang → selectLanguage falls back within enabledLanguageCodes().
      effect(() => {
        const user = store.currentUser();
        const code = AvailableLanguages[user?.userLanguage ?? DefaultLanguage];
        store.i18nService.setActiveLang(code, DefaultLanguageCode, store.enabledLanguageCodes());
      });

      // «Hilfetexte anzeigen»: the shared-ui fields read this, so the setting reaches every
      // form without each one passing it down. No user (visitor) → helpers stay on.
      const helperVisibility = inject(HelperVisibility);
      effect(() => helperVisibility.showHelpers.set(store.currentUser()?.showHelpers ?? true));

      // Start anonymous session immediately on bootstrap
      store.sessionService.startSession();

      // Upgrade session when user becomes authenticated
      effect(() => {
        const user = store.currentUser();
        if (user) {
          store.sessionService.upgradeSession(user);
        }
      });

      // End session on logout
      effect(() => {
        const fbUser = store.fbUser();
        if (fbUser === null) {
          store.sessionService.endSession();
        }
      });

      // Which readiness gate is still holding navigation. Only meaningful while the app is not
      // ready; it is the one thing the startup marks cannot say by themselves, because every
      // gate looks identical from the outside — a spinner.
      const bootState = (): BootState => ({
        phase: authPhase(store.fbUser()),
        hasCurrentUser: !!store.currentUser(),
        userReadSettled: !store.currentUserResource.isLoading(),
        categoriesLoading: store.categoriesResource.isLoading(),
        readinessTimedOut: store.readinessTimedOut(),
        authRestoreTimedOut: store.authRestoreTimedOut(),
      });

      // Make a stalled boot report itself. Nothing else can see this failure: reportStartupTiming
      // runs only when the app BECOMES ready, and writes a breadcrumb that needs a later error to
      // carry it — so a boot that simply hangs produced no error, no breadcrumb and no issue. The
      // user stared at a spinner and we had nothing to look at afterwards.
      // Wall-clock aware: a timer that fires long after its deadline saw a suspend, not a stall,
      // and is re-armed instead of reported (see armStartupStallCheck).
      armStartupStallCheck(() => store.isAppReady(), () => openBootGate(bootState()));

      // Readiness watchdog: if an authenticated user's UserModel hasn't loaded within
      // READINESS_TIMEOUT_MS (e.g. a hung users/{uid} read), stop blocking navigation so
      // they don't sit on the spinner forever. Fast missing-doc / permission-denied cases
      // are already handled synchronously by isDataReady. The effect intentionally does
      // NOT read readinessTimedOut, so setting it does not re-trigger this effect.
      effect((onCleanup) => {
        const authed = !!store.fbUser();
        const dataReady = store.isDataReady();
        if (!authed || dataReady) {
          patchState(store, { readinessTimedOut: false });
          return;
        }
        const handle = setTimeout(() => { markStartup('watchdog:fired'); patchState(store, { readinessTimedOut: true }); }, READINESS_TIMEOUT_MS);
        onCleanup(() => clearTimeout(handle));
      });

      // Auth-restore watchdog — the gap the watchdog above cannot close.
      //
      // `fbUser` is tri-state, and `undefined` (onAuthStateChanged has not emitted yet) made
      // BOTH gates above pass it by: isDataReady returns false for it, and the readiness
      // watchdog arms only when `authed` is true. So the one window with no data to wait for
      // was also the one window with no time limit: isAppReady stayed false indefinitely and
      // the user sat on the boot spinner until they reloaded the page by hand.
      //
      // This timer does not unblock navigation (see isDegradedSession for why); it turns the
      // endless spinner into the same "slow network — reload" panel the other stall shows.
      effect((onCleanup) => {
        if (store.fbUser() !== undefined) {
          patchState(store, { authRestoreTimedOut: false });
          clearStalledRestoreNote();
          return;
        }
        const handle = setTimeout(
          // Label deliberately avoids "auth": Sentry's server-side scrubber nulls any extra whose
          // key or value contains it, which is how this mark arrived as null on SCS-AQ.
          () => {
            markStartup('restore-watchdog:fired');
            markLookupTimeout();
            // Hung renewing an expired localStorage session: the next boot (the panel's "try
            // again") starts signed out instead of hanging the same way (SCS-AZ, BKA-8).
            if (storedSession === 'expired' && usesLocalStorageOnlySession()) noteStalledExpiredRestore();
            // Same hang on the IndexedDB-first (Chromium) path. That store cannot be cleared
            // before Auth starts on the next boot, so drop the expired session now (SCS-AZ).
            if (idbSession === 'expired') {
              void dropExpiredSessionIdb(store.env.firebase.apiKey)
                .then(dropped => { if (dropped) markStartup('session:idb:dropped-after-stall'); });
            }
            patchState(store, { authRestoreTimedOut: true });
          },
          READINESS_TIMEOUT_MS);
        onCleanup(() => clearTimeout(handle));
      });

      // Back in the app: show the persons others added or changed meanwhile. `focus` covers the desktop,
      // where a window left visible behind another one never becomes hidden.
      const refreshPersonsOnReturn = () => {
        if (document.visibilityState === 'visible') void store.personsRefresh.refresh(PERSONS_MAX_AGE_ON_RETURN_MS);
      };
      document.addEventListener('visibilitychange', refreshPersonsOnReturn);
      window.addEventListener('focus', refreshPersonsOnReturn);

      // End session when tab is hidden; restart when visible again
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
          store.sessionService.endSession();
        } else if (document.visibilityState === 'visible' && !store.sessionService.hasActiveSession) {
          store.sessionService.startSession().then(() => {
            const user = store.currentUser();
            if (user) store.sessionService.upgradeSession(user);
          });
        }
      });

      // Capacitor: a deep link (Universal Link on iOS, App Link on Android, or the
      // custom scheme) delivered to the ALREADY RUNNING app. iOS/Android apps are
      // singletons, so this foregrounds the existing instance instead of starting a
      // second one — the Firebase session stays alive and no re-login is needed.
      App.addListener('appUrlOpen', ({ url }) => {
        // recorded: iOS getLaunchUrl() returns this url after the next reload (spec 1.179)
        void store.appNavigationService.navigateToDeepLink(noteOpenedUrl(url, sessionStorageOrUndefined()));
      });

      // Cold start: the launch URL is consumed before any listener could be attached,
      // so it has to be read once at startup. Returns undefined for a normal launch.
      // Once per web-view session: the launch URL outlives a reload, and the portal reloads to switch
      // tenant (spec 1.179) — following it again re-opened /t/<id> in a loop.
      void App.getLaunchUrl()
        .then((launch) => store.appNavigationService.navigateToDeepLink(takeLaunchUrl(launch?.url, sessionStorageOrUndefined())))
        // not available outside a native shell — a plain browser load carries no launch URL
        .catch(() => undefined);

      // Capacitor: supplement visibilitychange on native iOS/Android
      App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) refreshPersonsOnReturn();
        if (!isActive) {
          store.sessionService.endSession();
        } else if (isActive && !store.sessionService.hasActiveSession) {
          store.sessionService.startSession().then(() => {
            const user = store.currentUser();
            if (user) store.sessionService.upgradeSession(user);
          });
        }
      });
    }
  })
);

/**
 * Compile-time contract: libs below the feature layer read AppStore through APP_STORE_MIN, which
 * every app provides with `useExisting: AppStore` — and `useExisting` is not type-checked. This
 * assignment is: if AppStore drops or retypes a member of AppStoreMin, shared-feature stops building.
 */
export function asAppStoreMin(store: InstanceType<typeof AppStore>): AppStoreMin {
  return store;
}
