import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AvatarInfo, CongratsModel } from '@okr/shared-models';
import { AlertService, downloadFile, resourceParams } from '@okr/shared-util-angular';
import { getAvatarInfo } from '@okr/shared-util-core';

import { CongratsService } from '@okr/social-congrats-data-access';
import type { CongratsAccess } from '@okr/social-congrats-ui';
import {
  buildCardHtml, CONGRATS_I18N_KEYS, congratsFileName, congratsFileType, CongratsListId, isCongrats, isCongratsEditable, isCongratsOwner, newCongrats,
  sharedTenantAfter,
} from '@okr/social-congrats-util';

import type { CongratsEdit } from './congrats-edit.modal';

export const CongratsStore = signalStore(
  withState({ listId: 'my' as CongratsListId, searchTerm: '' }),
  withProps(() => ({
    appStore: inject(AppStore),
    congratsService: inject(CongratsService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    i18n: inject(I18nService).translateAll(CONGRATS_I18N_KEYS),
  })),
  withProps((store) => ({
    cardsResource: rxResource({
      params: resourceParams(() => ({
        listId: store.listId(),
        uid: store.appStore.currentUser()?.okey ?? '',
        personKey: store.appStore.currentUser()?.personKey ?? '',
        tenantId: store.appStore.tenantId(),
      })),
      stream: ({ params: { listId, uid, personKey, tenantId } }) => {
        if (listId === 'authored') return uid ? store.congratsService.authored(uid) : of([] as CongratsModel[]);
        return personKey ? store.congratsService.archive(personKey, tenantId) : of([] as CongratsModel[]);
      },
    }),
  })),
  withComputed((store) => ({
    currentUser: computed(() => store.appStore.currentUser()),
    cards: computed(() => store.cardsResource.value() ?? []),
  })),
  withComputed((store) => ({
    filteredCards: computed(() => {
      const term = store.searchTerm().trim().toLowerCase();
      return store.cards().filter(c => `${c.title} ${c.authorName} ${c.recipientName}`.toLowerCase().includes(term));
    }),
  })),
  withMethods((store) => ({
    setListId(listId: string): void {
      patchState(store, { listId: listId === 'authored' ? 'authored' : 'my' });
    },
    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm });
    },
    isOwner(card: CongratsModel): boolean {
      return isCongratsOwner(card, store.currentUser()?.personKey);
    },
    mayEdit(card: CongratsModel): boolean {
      return isCongratsEditable(card, store.currentUser()?.okey);
    },

    async open(card: CongratsModel): Promise<void> {
      try {
        const [file, { CongratsViewModal }] = await Promise.all([store.congratsService.readFile(card), import('./congrats-view.modal')]);
        const modal = await store.modalController.create({ component: CongratsViewModal, componentProps: { card, file }, cssClass: 'modal-fullscreen' });
        await modal.present();
      } catch (e) {
        console.error('CongratsStore.open', e);
        void store.alertService.showToast(store.i18n.open_error());
      }
    },

    async edit(card: CongratsModel): Promise<void> {
      const { CongratsEditModal } = await import('./congrats-edit.modal');
      const modal = await store.modalController.create({ component: CongratsEditModal, componentProps: { card } });
      await modal.present();
      const { data, role } = await modal.onDidDismiss<CongratsEdit>();
      if (role !== 'confirm' || !data || !isCongrats(data.card, store.appStore.tenantId())) return;
      try {
        // create tells the user itself when it fails
        const key = data.card.okey || await store.congratsService.create(data.card, store.i18n.save_error());
        if (!key) return;
        if (data.card.okey) await store.congratsService.update(data.card);
        if (data.file) await store.congratsService.uploadFile(key, data.file, congratsFileType(data.file));
        else if (data.file === null && data.card.filePath) await store.congratsService.removeFile(key);
        void store.alertService.showToast(store.i18n.save_conf());
      } catch (e) {
        console.error('CongratsStore.edit', e);
        void store.alertService.showToast(store.i18n.save_error());
      }
    },

    /** Hands the card out as one file that opens in every browser, animation and music included. */
    async shareAsFile(card: CongratsModel): Promise<void> {
      const { i18n } = store;
      let url = '';
      try {
        const file = await store.congratsService.readFile(card);
        const html = buildCardHtml(card, { open: i18n.card_open(), from: i18n.card_from(), sound: i18n.card_sound(), picture: i18n.card_picture() }, file);
        url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
        await downloadFile(url, congratsFileName(card));
      } catch (e) {
        console.error('CongratsStore.shareAsFile', e);
        void store.alertService.showToast(i18n.share_error());
      } finally {
        if (url) URL.revokeObjectURL(url);
      }
    },

    async changeAccess(card: CongratsModel): Promise<void> {
      const tenantId = store.appStore.tenantId();
      const persons = card.sharedWith.map((key): AvatarInfo => {
        const person = store.appStore.allPersons().find(p => p.okey === key);
        const name = store.i18n.access_unknown(); // kept in the list: chosen in another app of the owner
        return (person && getAvatarInfo(person, 'person')) ?? { key, name1: '', name2: name, label: name, modelType: 'person', type: '', subType: '' };
      });
      const access: CongratsAccess = { persons, everyone: card.sharedTenant === tenantId };
      const { CongratsAccessModal } = await import('./congrats-access.modal');
      const modal = await store.modalController.create({ component: CongratsAccessModal, componentProps: { access } });
      await modal.present();
      const { data, role } = await modal.onDidDismiss<CongratsAccess>();
      if (role !== 'confirm' || !data) return;
      try {
        await store.congratsService.share(card.okey, data.persons.map(p => p.key), sharedTenantAfter(card.sharedTenant, data.everyone, tenantId));
        void store.alertService.showToast(store.i18n.save_conf());
      } catch (e) {
        console.error('CongratsStore.changeAccess', e);
        void store.alertService.showToast(store.i18n.save_error());
      }
    },

    async delete(card: CongratsModel): Promise<void> {
      if (!await store.alertService.confirm(store.i18n.delete_confirm(), true)) return;
      await store.congratsService.delete(card, store.i18n.delete_conf(), store.i18n.delete_error());
    },
  })),
  withMethods((store) => ({
    async add(): Promise<void> {
      const user = store.currentUser();
      if (user) await store.edit(newCongrats(store.appStore.tenantId(), user));
    },
  })),
);
