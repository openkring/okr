import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { GroupModel, NewsletterSubscriptionModel } from '@okr/shared-models';
import { AlertService, showToast } from '@okr/shared-util-angular';
import { canManageNewsletter, fill, hasRole, nameMatches } from '@okr/shared-util-core';

import type { VersandRecipient } from '@okr/content-pdf-template-feature';
import { NewsletterDraft, NewsletterSubscriptionService } from '@okr/relationship-newsletter-data-access';
import {
  activeSubscribers, isActiveSubscription, NEWSLETTER_I18N_KEYS, newNewsletter, partitionNewsletters, toNewsletterDraft, withAdminKeys,
} from '@okr/relationship-newsletter-util';
import { isNewsletterGroup } from '@okr/subject-group-util';

export type NewsletterState = {
  groupKey: string;
  searchTerm: string;
};

const initialState: NewsletterState = {
  groupKey: '',
  searchTerm: '',
};

/**
 * The subscribers of one newsletter group (spec 1.169 §5.8) and the actions on them: end a
 * subscription (`leaveNewsletter`) and open the Versand to all active subscribers.
 */
export const NewsletterStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    subscriptionService: inject(NewsletterSubscriptionService),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    alertService: inject(AlertService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(NEWSLETTER_I18N_KEYS),
  })),
  withComputed((store) => ({
    tenantId: computed(() => store.appStore.tenantId()),
    currentUser: computed(() => store.appStore.currentUser()),
    /** The newsletter group; undefined while loading or when the key names no newsletter. */
    group: computed(() => {
      const group = store.appStore.getGroup(store.groupKey());
      return isNewsletterGroup(group) ? group : undefined;
    }),
  })),
  withComputed((store) => ({
    /**
     * Mirrors the read rule (spec 1.213 §5.2): the tenant's managers, the newsletter's own admins and, for a
     * group's newsletter, the admins of that group. Without it the query would only be refused.
     */
    canSee: computed(() => {
      const group = store.group();
      const user = store.currentUser();
      if (!group || !user) return false;
      const parent = group.parentModelType === 'group' ? store.appStore.getGroup(group.parentKey) : undefined;
      const viewer = { personKey: user.personKey, roles: user.roles, tenantId: store.appStore.tenantId() };
      return canManageNewsletter(withAdminKeys(group), viewer, parent ? withAdminKeys(parent) : undefined);
    }),
    /** The import is for member admins and admins only (a newsletter's own admins may not). */
    canImport: computed(() => {
      const user = store.currentUser();
      return !!store.group() && !!user && (hasRole('memberAdmin', user));
    }),
  })),
  withProps((store) => ({
    subscriptionsResource: rxResource({
      params: () => ({
        tenantId: store.tenantId(),
        groupKey: store.groupKey(),
        canSee: store.canSee(),
      }),
      stream: ({ params }) => {
        if (!params.tenantId || !params.groupKey || !params.canSee) return of([] as NewsletterSubscriptionModel[]);
        return store.subscriptionService.listByGroup(params.tenantId, params.groupKey);
      },
    }),
  })),
  withComputed((store) => ({
    /** The active subscriptions, sorted by name. */
    subscribers: computed(() => activeSubscribers(store.subscriptionsResource.value() ?? [])),
    isLoading: computed(() => store.subscriptionsResource.isLoading() || store.appStore.isReferenceDataLoading()),
  })),
  withComputed((store) => ({
    activeCount: computed(() => store.subscribers().length),
    filteredSubscribers: computed(() => store.subscribers().filter((s) => nameMatches(s.personName, store.searchTerm()))),
  })),
  withMethods((store) => ({
    setGroupKey(groupKey: string): void {
      patchState(store, { groupKey });
    },
    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm });
    },

    /**
     * Opens the Versand to every active subscriber. `groupKey` (the newsletter) is passed for every
     * caller, elevated ones too: the server then admits only subscribers, adds the personal unsubscribe
     * link, and prices the letters with it (spec 1.169 §5.6).
     */
    async openVersand(): Promise<void> {
      const group = store.group();
      if (!group || !store.canSee()) return;
      await store.appStore.loadDirectory(store.subscribers().map(s => `person.${s.personKey}`));
      const recipients: VersandRecipient[] = store.subscribers().map((s) => ({
        personKey: s.personKey,
        name: s.personName,
        email: store.appStore.getDirectoryEntry(`person.${s.personKey}`)?.favEmail ?? '',
      }));
      // loaded on demand: the Versand flow is heavy and this lib is also imported by the profile page
      const { openBulkEmailFlow } = await import('@okr/content-pdf-template-feature');
      await openBulkEmailFlow({
        modalController: store.modalController,
        firestoreService: store.firestoreService,
        appStore: store.appStore,
        tenantId: store.tenantId(),
      }, recipients, undefined, undefined, group.okey, { newsletter: true });
    },

    /**
     * Opens the Mailchimp import for this newsletter (member admins and admins only — the callable checks
     * it again). The modal is loaded on demand.
     */
    async openImport(): Promise<void> {
      const group = store.group();
      if (!group || !store.canImport()) return;
      const { NewsletterImportModal } = await import('./newsletter-import.modal');
      const modal = await store.modalController.create({
        component: NewsletterImportModal,
        cssClass: 'modal-narrow',
        componentProps: { tenantId: store.tenantId(), groupKey: group.okey },
      });
      await modal.present();
      await modal.onWillDismiss();
    },

    /** Ends one subscription after a confirmation; the server sets `dateOfExit` (and may release the person). */
    async endSubscription(subscriptionKey: string): Promise<void> {
      const subscription = store.subscribers().find((s) => s.okey === subscriptionKey);
      if (!subscription) return;
      const name = subscription.personName;
      const confirmed = await store.alertService.confirm(fill(store.i18n.unsubscribe_confirm(), { name }), true);
      if (!confirmed) return;
      try {
        await store.subscriptionService.leave(store.tenantId(), subscriptionKey);
        await showToast(store.toastController, fill(store.i18n.unsubscribe_conf(), { name }));
      } catch (err) {
        console.error('NewsletterStore.endSubscription: leaveNewsletter failed', err);
        await showToast(store.toastController, store.i18n.unsubscribe_error());
      }
    },
  })),
);

/**
 * The newsletter lists of the «Newsletter» page and the group page (spec 1.213 §5.3): `available`
 * (visible, not subscribed), `subscribed` (an active subscription of the current person) and `managed`
 * (the person may manage it; overlaps the others). The split is the pure `partitionNewsletters`.
 */
export const NewsletterListsStore = signalStore(
  withProps(() => ({
    appStore: inject(AppStore),
    subscriptionService: inject(NewsletterSubscriptionService),
    modalController: inject(ModalController),
    toastController: inject(ToastController),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(NEWSLETTER_I18N_KEYS),
  })),
  withComputed((store) => ({
    tenantId: computed(() => store.appStore.tenantId()),
    personKey: computed(() => store.appStore.currentUser()?.personKey ?? ''),
  })),
  withProps((store) => ({
    newslettersResource: rxResource({
      params: () => ({ tenantId: store.tenantId(), personKey: store.personKey() }),
      stream: ({ params }) => (!params.tenantId || !params.personKey)
        ? of([] as GroupModel[])
        : store.subscriptionService.listNewsletters(params.tenantId),
    }),
    mySubscriptionsResource: rxResource({
      params: () => ({ tenantId: store.tenantId(), personKey: store.personKey() }),
      stream: ({ params }) => (!params.tenantId || !params.personKey)
        ? of([] as NewsletterSubscriptionModel[])
        : store.subscriptionService.listMine(params.tenantId, params.personKey),
    }),
  })),
  withComputed((store) => ({
    partition: computed(() => {
      const user = store.appStore.currentUser();
      if (!user) return { available: [], subscribed: [], managed: [] };
      const viewer = { personKey: user.personKey, roles: user.roles, tenantId: store.tenantId() };
      const groupsByKey = new Map<string, GroupModel>(
        (store.newslettersResource.value() ?? []).map((g) => [g.okey, g] as [string, GroupModel]));
      // parent groups of group newsletters come from the app store
      for (const nl of store.newslettersResource.value() ?? []) {
        const parent = nl.parentModelType === 'group' ? store.appStore.getGroup(nl.parentKey) : undefined;
        if (parent) groupsByKey.set(parent.okey, parent);
      }
      return partitionNewsletters(store.newslettersResource.value() ?? [], store.mySubscriptionsResource.value() ?? [], viewer, groupsByKey);
    }),
    isLoading: computed(() => store.newslettersResource.isLoading() || store.mySubscriptionsResource.isLoading()),
    /** Both lists were loaded once for the signed-in person; stays true while they reload. */
    hasLoaded: computed(() => store.personKey() !== ''
      && store.newslettersResource.hasValue() && store.mySubscriptionsResource.hasValue()),
  })),
  withComputed((store) => ({
    available: computed(() => store.partition().available),
    subscribed: computed(() => store.partition().subscribed),
    managed: computed(() => store.partition().managed),
    /** Only the tenant's managers create newsletters (owner: the tenant org); a group's comes from the group (§5.4). */
    canCreate: computed(() => {
      const user = store.appStore.currentUser();
      return !!user && canManageNewsletter({ adminKeys: [], tenants: [store.tenantId()] } as unknown as GroupModel,
        { personKey: user.personKey, roles: user.roles, tenantId: store.tenantId() });
    }),
  })),
  withMethods((store) => ({
    /** The newsletter with this key among the visible or managed ones (admin keys normalised); undefined otherwise. */
    newsletter(key: string): GroupModel | undefined {
      const { available, subscribed, managed } = store.partition();
      return [...subscribed, ...available, ...managed].find((n) => n.okey === key);
    },
    isSubscribed(key: string): boolean {
      return store.subscribed().some((n) => n.okey === key);
    },
    isManaged(key: string): boolean {
      return store.managed().some((n) => n.okey === key);
    },
    /** Whether the person may see (and so subscribe to) it: `isNewsletterVisibleTo`, via the partition. Managing alone is not enough. */
    isVisible(key: string): boolean {
      return store.available().some((n) => n.okey === key) || store.subscribed().some((n) => n.okey === key);
    },
  })),
  withMethods((store) => ({
    /** Subscribes the current person and answers with a toast; true when the subscription is active afterwards. */
    async subscribe(newsletterKey: string): Promise<boolean> {
      try {
        const state = await store.subscriptionService.subscribe(store.tenantId(), newsletterKey);
        await showToast(store.toastController, state === 'subscribed' ? store.i18n.subscribe_done() : store.i18n.subscribe_already());
        store.mySubscriptionsResource.reload();
        return true;
      } catch (err) {
        console.error('NewsletterListsStore.subscribe: subscribeNewsletter failed', err);
        await showToast(store.toastController, store.i18n.subscribe_error());
        return false;
      }
    },
    /** Saves (creates or updates) a newsletter and reloads the lists; throws on failure so the caller can report. */
    async save(newsletter: NewsletterDraft, archive = false): Promise<string> {
      const key = await store.subscriptionService.save(store.tenantId(), newsletter, archive);
      store.newslettersResource.reload();
      return key;
    },
    reload(): void {
      store.newslettersResource.reload();
      store.mySubscriptionsResource.reload();
    },
    /** Ends the current person's subscription of a newsletter after a confirmation (`leaveNewsletter`). */
    async unsubscribe(newsletter: GroupModel): Promise<boolean> {
      const personKey = store.personKey();
      const subscription = (store.mySubscriptionsResource.value() ?? [])
        .find((s) => s.groupKey === newsletter.okey && s.personKey === personKey && isActiveSubscription(s));
      if (!subscription) return false;
      const done = await store.subscriptionService.leaveWithConfirm(store.tenantId(), subscription.okey, {
        confirm: fill(store.i18n.leave_confirm(), { name: newsletter.name }),
        ok: store.i18n.leave(),
        cancel: store.i18n.cancel(),
        done: store.i18n.leave_done(),
        error: store.i18n.leave_error(),
      });
      if (done) store.mySubscriptionsResource.reload();
      return done;
    },
  })),
  withMethods((store) => ({
    /**
     * Opens the newsletter form — for an existing newsletter, or a new org newsletter when none is given —
     * and saves the result through `saveNewsletter`, with the current admins always included.
     */
    async edit(newsletter?: GroupModel): Promise<void> {
      if (!newsletter && !store.canCreate()) return;
      // loaded on demand: the modal pulls in the person picker
      const { NewsletterEditModal } = await import('./newsletter-edit.modal');
      const modal = await store.modalController.create({
        component: NewsletterEditModal,
        componentProps: {
          newsletter: newsletter ?? newNewsletter(store.tenantId()),
          currentUser: store.appStore.currentUser(),
          tenantId: store.tenantId(),
          readOnly: false,
        },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<GroupModel>();
      if (role !== 'confirm' || !data) return;
      try {
        await store.save(toNewsletterDraft(data));
        await showToast(store.toastController, store.i18n.save_done());
      } catch (err) {
        console.error('NewsletterListsStore.edit: saveNewsletter failed', err);
        await showToast(store.toastController, store.i18n.save_error());
      }
    },
  })),
);
