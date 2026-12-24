import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { combineLatest, map, Observable, of } from 'rxjs';

import { DocumentService } from '@okr/content-document-data-access';
import { AVATAR_INFO_SHAPE, AvatarInfo, IMAGE_STYLE_SHAPE, ImageConfig, ImageType, ListingModel, PersonModelName } from '@okr/shared-models';
import { showImageSlider } from '@okr/shared-ui';
import { lazyService, navigateByUrl, resourceParams } from '@okr/shared-util-angular';
import { hasRole, isPerson } from '@okr/shared-util-core';
import { ListingService, MarketplaceBoardService, MarketplaceItemService } from '@okr/social-marketplace-data-access';
import { getListingActions, itemDetailRows } from '@okr/social-marketplace-util';

import { ListingActions } from './listing-actions';

export type ListingPageState = {
  boardKey: string;
  listingKey: string;
};

const initialState: ListingPageState = {
  boardKey: '',
  listingKey: '',
};

/** One listing on its detail page, with its board, its images and the caller's actions (spec 1.183 §11.2). */
export const ListingStore = signalStore(
  withState(initialState),
  withProps(() => ({
    actions: inject(ListingActions),
    boardService: inject(MarketplaceBoardService),
    listingService: inject(ListingService),
    itemService: inject(MarketplaceItemService),
    documentService: inject(DocumentService),
    modalController: inject(ModalController),
    router: inject(Router),
    // lazy: only an admin who saves the author's person needs it
    personService: lazyService(inject(Injector), () => import('@okr/subject-person-data-access').then((m) => m.PersonService)),
  })),
  withProps((store) => ({
    appStore: store.actions.appStore,
    i18n: store.actions.i18n,
    listingResource: rxResource({
      params: resourceParams(() => ({ listingKey: store.listingKey() })),
      stream: ({ params }) => store.listingService.read(params.listingKey),
    }),
    boardResource: rxResource({
      params: resourceParams(() => ({ boardKey: store.boardKey() })),
      stream: ({ params }) => store.boardService.read(params.boardKey),
    }),
  })),
  withComputed((store) => {
    // value() throws while a resource is in error state (e.g. a read the rules refuse) — read it only when there is one
    // an archived (removed) listing reads as gone
    const listing = computed(() => {
      const value = store.listingResource.hasValue() ? store.listingResource.value() : undefined;
      return value?.isArchived ? undefined : value;
    });
    const board = computed(() => (store.boardResource.hasValue() ? store.boardResource.value() : undefined));
    return {
      listing,
      board,
      isLoading: computed(() => store.listingResource.isLoading() || store.boardResource.isLoading()),
      isBoardAdmin: computed(() => store.actions.isBoardAdmin(board())),
      isClosed: computed(() => listing()?.state === 'closed'),
      /** questions stay open while the listing is open or reserved (spec 1.183 §8.1) */
      commentsReadOnly: computed(() => !['open', 'reserved'].includes(listing()?.state ?? '')),
      /** the author as an avatar (portrait, first and last name); the stored authorName when the person is not loaded */
      author: computed((): AvatarInfo | undefined => {
        const l = listing();
        if (!l?.authorKey) return undefined;
        const person = store.appStore.getPerson(l.authorKey);
        return {
          ...AVATAR_INFO_SHAPE,
          key: l.authorKey,
          name1: person ? person.firstName : l.authorName,
          name2: person ? person.lastName : '',
        };
      }),
      currentUser: computed(() => store.appStore.currentUser()),
      canContact: computed(() => store.actions.canContact(listing())),
      canEmail: computed(() => store.actions.canContact(listing()) && !!board()?.allowEmailContact),
      hasActions: computed(() => {
        const l = listing();
        const b = board();
        if (!l) return false;
        return l.state === 'open' || l.state === 'reserved' || (!!b && getListingActions(l, b, store.actions.actorsOf(l, b)).length > 0);
      }),
    };
  }),
  withProps((store) => ({
    // the listing's item (D11): its own resources/<okey>, or a club resource a board admin linked; '' (legacy) reads nothing
    itemResource: rxResource({
      params: resourceParams(() => ({ resourceKey: store.listing()?.resourceKey ?? '' })),
      stream: ({ params }) => store.itemService.read(params.resourceKey),
    }),
    imagesResource: rxResource({
      params: resourceParams(() => ({ imageKeys: store.listing()?.imageKeys ?? [] })),
      stream: ({ params }): Observable<ImageConfig[]> => {
        if (params.imageKeys.length === 0) return of([]);
        return combineLatest(params.imageKeys.map((key) => store.documentService.read(key))).pipe(
          map((docs) => docs
            .filter((doc) => !!doc?.fullPath)
            .map((doc) => ({
              label: doc?.title ?? '',
              type: ImageType.Image,
              url: doc?.fullPath ?? '',
              actionUrl: '',
              altText: store.listing()?.title ?? '',
              overlay: '',
              documentKey: doc?.okey ?? '',
            }) as ImageConfig))
        );
      },
    }),
  })),
  withComputed((store) => ({
    images: computed(() => store.imagesResource.value() ?? []),
  })),
  withMethods((store) => ({
    setKeys(boardKey: string, listingKey: string): void {
      patchState(store, { boardKey: boardKey ?? '', listingKey: listingKey ?? '' });
    },

    async showImage(image: ImageConfig): Promise<void> {
      const images = store.images();
      const index = Math.max(0, images.findIndex((i) => i.url === image.url));
      await showImageSlider(store.modalController, images, { ...IMAGE_STYLE_SHAPE }, index);
    },

    /** the author's person: read-only for members, editable for member admins (as in the person list) */
    async showAuthor(): Promise<void> {
      const authorKey = store.listing()?.authorKey;
      const person = authorKey ? store.appStore.getPerson(authorKey) : undefined;
      if (!person) return;
      const currentUser = store.appStore.currentUser();
      const tenantId = store.appStore.tenantId();
      const readOnly = !hasRole('memberAdmin', currentUser);
      const { PersonEditModal } = await import('@okr/subject-person-feature');
      const modal = await store.modalController.create({
        component: PersonEditModal,
        componentProps: {
          person,
          currentUser,
          tagModel: PersonModelName,
          tenantId,
          genders: store.appStore.getCategory('gender'),
          readOnly,
        },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (readOnly || role !== 'confirm' || !isPerson(data, tenantId)) return;
      await (await store.personService()).update(data, currentUser);
    },

    async showActions(): Promise<void> {
      const listing = store.listing();
      if (!listing) return;
      const outcome = await store.actions.showActions(listing, store.board());
      // a removed listing is gone (or archived): back to its board
      if (outcome === 'remove') await navigateByUrl(store.router, `/private/marketplace/${listing.boardKey}`);
    },

    async contactByDm(): Promise<void> {
      const listing = store.listing();
      if (listing) await store.actions.contactByDm(listing);
    },

    async contactByEmail(): Promise<void> {
      const listing = store.listing();
      const board = store.board();
      if (listing && board) await store.actions.contactByEmail(listing, board);
    },

    /** the item's rows (brand, model, size, weight, the board's fields); a legacy listing shows its old properties */
    itemRows(listing: ListingModel): { key: string; value: string }[] {
      const board = store.board();
      if (!board) return [];
      const item = store.itemResource.hasValue() ? store.itemResource.value() : undefined;
      const i18n = store.i18n();
      return itemDetailRows(item, board, listing, { brand: i18n.item_brand, model: i18n.item_model, size: i18n.item_size, weight: i18n.item_weight_row });
    },
  })),
);
