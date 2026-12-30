import { computed, inject, Injector, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { signalStore, withComputed, withMethods, withProps } from '@ngrx/signals';
import { firstValueFrom } from 'rxjs';

import { isTripDeleted, KIOSK_COUNTDOWN_DEFAULT, KioskMessageFormData, TRIP_I18N_KEYS } from '@okr/trip-util';
import { I18nService } from '@okr/shared-i18n';

import { KioskStatus, KioskStatusCollection, AppStore } from '@okr/shared-feature';
import { ChatStatusService, FirestoreService } from '@okr/shared-data-access';
import { TripModel } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';
import { chatBlockedAlertMessage, fill, getTodayStr, isChatBlockedError } from '@okr/shared-util-core';

import { UserService } from '@okr/user-data-access';
import { TripService } from '@okr/trip-data-access';

/**
 * Remote operations on the tenant's kiosk devices (see the `kiosk` skill).
 *
 * Every command is a plain field write on `kiosk-status/{uid}` — the device holds an open
 * `onSnapshot` on its own document and acts on what appears there (`KioskStatusService`). No
 * push channel, no Cloud Function: the device is already listening, and a kiosk that is off
 * simply picks the command up the next time it starts.
 */
export const TripKioskStore = signalStore(
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    userService: inject(UserService),
    tripService: inject(TripService),
    alertService: inject(AlertService),
    chatStatus: inject(ChatStatusService),
    modalController: inject(ModalController),
    injector: inject(Injector),
    i18nService: inject(I18nService),
  })),
  withProps(store => ({
    i18n: store.i18nService.translateAll(TRIP_I18N_KEYS),
  })),
  withProps(store => ({
    kiosksResource: rxResource({
      params: () => ({ tenantId: store.appStore.tenantId() }),
      // NOT getSystemQuery(): that adds `isArchived == false`, and telemetry documents carry no
      // such field, so it would match nothing. orderBy 'none' keeps this off a composite index —
      // a tenant has one or two kiosks, so the sort below is free.
      stream: ({ params }) => store.firestoreService.searchData<KioskStatus>(
        KioskStatusCollection,
        [{ key: 'tenants', operator: 'array-contains', value: params.tenantId }],
        'none',
      ),
    }),
    tripsResource: rxResource({
      params: () => ({ tenantId: store.appStore.tenantId() }),
      // open-ended: a screen left open past midnight still receives the trips of the new day
      stream: () => store.tripService.listRange(getTodayStr()),
    }),
  })),
  withProps(() => ({
    /** Re-read on every action so the relative "seen" ages do not go stale while the screen is open. */
    now: signal(Date.now()),
  })),
  withComputed(store => ({
    isLoading: computed(() => store.kiosksResource.isLoading()),
    kiosks: computed(() =>
      [...(store.kiosksResource.value() ?? [])].sort((a, b) => (b.seen ?? '').localeCompare(a.seen ?? ''))
    ),
    /** Today's trips, newest first — the quickest "is the kiosk actually being used" check there is. */
    todaysTrips: computed(() => {
      const today = getTodayStr();
      return (store.tripsResource.value() ?? [])
        .filter((trip: TripModel) => trip.startDate === today && !isTripDeleted(trip.state))
        .sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));
    }),
  })),
  withMethods(store => ({

    async refresh(): Promise<void> {
      store.now.set(Date.now());
      // reload() alone would replay the last snapshot (see FirestoreService.refreshCollection)
      await Promise.all([store.firestoreService.refreshCollection(KioskStatusCollection), store.tripService.refresh()]);
      store.kiosksResource.reload();
      store.tripsResource.reload();
    },

    /** Reload the kiosk's browser page — the way to pull a freshly deployed version onto it. */
    async reloadKiosk(kiosk: KioskStatus): Promise<void> {
      const confirmed = await store.alertService.confirm(
        fill(store.i18n.kiosk_reload_ask(), { device: kiosk.device }), true
      );
      if (!confirmed) return;
      await this.sendCommand(kiosk, { reloadAt: new Date().toISOString() }, store.i18n.kiosk_reload_conf());
    },

    /**
     * Pop a message on the kiosk screen (e.g. "Bitte Boot 3 nicht mehr benutzen"), optionally
     * with a countdown after which the device closes it again — nobody may be standing in
     * front of an unattended kiosk to press OK.
     */
    async sendAlert(kiosk: KioskStatus): Promise<void> {
      const { KioskMessageEditModal } = await import('@okr/trip-ui');
      const modal = await store.modalController.create({
        component: KioskMessageEditModal,
        componentProps: {
          kioskMessage: { message: '', withCountdown: false, countdown: KIOSK_COUNTDOWN_DEFAULT } as KioskMessageFormData,
          title: `Mitteilung an ${kiosk.device}`,
        },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<KioskMessageFormData>();
      if (role !== 'confirm' || !data?.message) return;
      await this.sendCommand(kiosk, {
        alertAt: new Date().toISOString(),
        alertMessage: data.message,
        // 0 = no countdown; the device then waits for OK as before
        alertCountdown: data.withCountdown ? data.countdown : 0,
      }, store.i18n.kiosk_message_sent());
    },

    /** Read-only mode: the Logbuch stays visible, new and changed trips are refused. */
    async toggleLock(kiosk: KioskStatus): Promise<void> {
      const locked = kiosk.locked !== true;
      await this.sendCommand(kiosk, { locked }, locked ? store.i18n.kiosk_locked_conf() : store.i18n.kiosk_unlocked_conf());
    },

    async sendCommand(kiosk: KioskStatus, command: Partial<KioskStatus>, confirmMessage: string): Promise<void> {
      await store.firestoreService.updateObject(
        KioskStatusCollection, kiosk.uid, command, false, confirmMessage, store.appStore.currentUser()
      );
      store.now.set(Date.now());
    },

    /**
     * Place a video call to the device. The kiosk auto-answers into its floating call window
     * (`KioskCallWindow`, mounted for kiosk-only users), so nobody has to accept anything there.
     *
     * matrix-js-sdk is ~700KB — imported dynamically so the AOC bundle does not carry it.
     */
    async callKiosk(kiosk: KioskStatus): Promise<void> {
      const user = await firstValueFrom(store.userService.read(kiosk.uid));
      if (!user?.personKey) {
        await store.alertService.showToast(store.i18n.kiosk_no_person());
        return;
      }
      // 1.107: no call while the chat is blocked — and no matrix-js-sdk download for nothing
      if (store.chatStatus.isEffectivelyBlocked(store.appStore.currentUser()?.personKey)) {
        await this.showChatBlockedCallNotice();
        return;
      }
      try {
        const { MatrixChatService } = await import('@okr/chat-data-access');
        const matrixService = store.injector.get(MatrixChatService);
        await matrixService.ensureInitialized();
        const room = await matrixService.createDirectRoom(user.personKey);
        await matrixService.startVideoCall(room.roomId, store.appStore.currentUser());
      } catch (error) {
        if (isChatBlockedError(error, store.chatStatus.isEffectivelyBlocked(store.appStore.currentUser()?.personKey))) {
          await this.showChatBlockedCallNotice();
          return;
        }
        console.error('TripKioskStore.callKiosk: failed to start the call:', error);
        await store.alertService.showToast(store.i18n.kiosk_call_failed());
      }
    },

    /** 1.107: the admin's maintenance message (or the default) plus «calls are not possible». */
    async showChatBlockedCallNotice(): Promise<void> {
      await store.alertService.notify(
        store.i18n.chat_blocked_title(),
        chatBlockedAlertMessage(store.chatStatus.message(), store.i18n.chat_blocked_default(), store.i18n.chat_blocked_call()),
      );
    },
  })),
);
