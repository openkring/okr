import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AOC_NOTIFICATIONS_I18N_KEYS, filterNotificationRows, NotificationRow, notificationRows, NotificationTexts } from '@okr/aoc-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DeliveryChannel, NOTIFICATION_SOURCES, NotificationSettings, NotificationSource } from '@okr/shared-models';
import { NOTIFICATION_CHANNEL_I18N_KEYS, NOTIFICATION_SOURCE_I18N_KEYS } from '@okr/shared-ui';
import { changedNotificationsBaseline, notificationSettingsOf, visibleNotificationSources } from '@okr/shared-util-core';
import { FeatureStore } from '@okr/tenant-feature';
import { UserService } from '@okr/user-data-access';

type AocNotificationsState = {
  searchTerm: string;
  onlyDeviating: boolean;
  source: NotificationSource | 'all';
};

const initialState: AocNotificationsState = {
  searchTerm: '',
  onlyDeviating: false,
  source: 'all',
};

/** How each user of the tenant is notified, and the change of it by an admin (spec 1.241 §10). */
export const AocNotificationsStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    featureStore: inject(FeatureStore),
    userService: inject(UserService),
    modalController: inject(ModalController),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(AOC_NOTIFICATIONS_I18N_KEYS),
    sourceI18n: store.i18nService.translateAll(NOTIFICATION_SOURCE_I18N_KEYS),
    channelI18n: store.i18nService.translateAll(NOTIFICATION_CHANNEL_I18N_KEYS),
    // a live list: a save, also one by the member, shows without a reload
    usersResource: rxResource({
      stream: () => store.userService.list(),
    }),
  })),
  withComputed((store) => ({
    isLoading: computed(() => store.usersResource.isLoading()),
    /** the sources this tenant uses */
    sources: computed(() => visibleNotificationSources(store.featureStore.isEnabled())),
    texts: computed((): NotificationTexts => ({
      source: Object.fromEntries(NOTIFICATION_SOURCES.map((source) => [source, store.sourceI18n[source]()])) as Record<NotificationSource, string>,
      channel: {
        [DeliveryChannel.Chat]: store.channelI18n[DeliveryChannel.Chat](),
        [DeliveryChannel.Email]: store.channelI18n[DeliveryChannel.Email](),
        [DeliveryChannel.Post]: store.channelI18n[DeliveryChannel.Post](),
      },
      off: store.i18n.off(),
      standard: store.i18n.standard(),
    })),
  })),
  withComputed((store) => ({
    rows: computed(() => notificationRows(
      store.usersResource.value() ?? [], store.appStore.tenantId(), notificationSettingsOf(store.appStore.appConfig()), store.sources())),
  })),
  withComputed((store) => ({
    filteredRows: computed(() => filterNotificationRows(store.rows(), store.searchTerm(), store.onlyDeviating(), store.source())),
  })),
  withMethods((store) => {
    let isEditing = false;

    return {
      setSearchTerm(searchTerm: string): void {
        patchState(store, { searchTerm });
      },
      setOnlyDeviating(onlyDeviating: boolean): void {
        patchState(store, { onlyDeviating });
      },
      setSource(value: string): void {
        patchState(store, { source: NOTIFICATION_SOURCES.find((source) => source === value) ?? 'all' });
      },

      /**
       * The modal works on the user as listed now; a later update of the list does not reach it.
       * A second tap while a modal is opening or open does nothing.
       */
      async edit({ user, name }: NotificationRow): Promise<void> {
        if (isEditing) return;
        isEditing = true;
        try {
          const { AocNotificationsEditModal } = await import('./aoc-notifications-edit.modal');
          const modal = await store.modalController.create({
            component: AocNotificationsEditModal,
            componentProps: {
              user,
              name: name || store.i18n.no_name(),
              sources: store.sources(),
              saveSettings: async (edited: NotificationSettings): Promise<boolean> => {
                const baseline = changedNotificationsBaseline(user, edited);
                return !baseline || store.userService.saveNotifications(user.okey, baseline, edited, store.appStore.currentUser());
              },
            },
          });
          await modal.present();
          await modal.onDidDismiss();
        } finally {
          isEditing = false;
        }
      },
    };
  }),
);
