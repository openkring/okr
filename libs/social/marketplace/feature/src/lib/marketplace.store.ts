import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { combineLatest, firstValueFrom, map, Observable, of } from 'rxjs';

import { DocumentService } from '@okr/content-document-data-access';
import { InquiryModel, ListingDirection, ListingModel, MarketplaceBoardModel, MarketplaceSubscriptionModel, OfferKind } from '@okr/shared-models';
import { resourceParams } from '@okr/shared-util-angular';
import { debugListLoaded } from '@okr/shared-util-core';
import { InquiryService, ListingService, MarketplaceBoardService, MarketplaceSubscriptionService } from '@okr/social-marketplace-data-access';
import { BoardEditModal, SubscriptionEditModal } from '@okr/social-marketplace-ui';
import { countByCategory, filterListings, ListingFilter, SubscriptionFormModel } from '@okr/social-marketplace-util';

import { ListingActions } from './listing-actions';

export type MarketplaceState = {
  boardKey: string;
  searchTerm: string;
  direction: ListingDirection;
  categoryKey: string;
  offerKind: OfferKind | '';
  onlyFree: boolean;
  /** board admins only (ruling F3): the read rule hides closed listings from everybody else */
  showClosed: boolean;
  /** board admins only: the «Zur Prüfung» queue instead of the board list */
  showReview: boolean;
  /** «Meine Inserate» loads the caller's listings across boards and their inquiries */
  loadMine: boolean;
};

const initialState: MarketplaceState = {
  boardKey: '',
  searchTerm: '',
  direction: 'offer',
  categoryKey: '',
  offerKind: '',
  onlyFree: false,
  showClosed: false,
  showReview: false,
  loadMine: false,
};

/** Boards, a board's listings with their filters, the review queue and «Meine Inserate» (spec 1.183 §11.1, §11.4). */
export const MarketplaceStore = signalStore(
  withState(initialState),
  withProps(() => ({
    actions: inject(ListingActions),
    boardService: inject(MarketplaceBoardService),
    listingService: inject(ListingService),
    inquiryService: inject(InquiryService),
    subscriptionService: inject(MarketplaceSubscriptionService),
    documentService: inject(DocumentService),
    modalController: inject(ModalController),
  })),
  withProps((store) => ({
    appStore: store.actions.appStore,
    i18n: store.actions.i18n,
  })),
  withComputed((store) => ({
    currentUser: computed(() => store.appStore.currentUser()),
    tenantId: computed(() => store.appStore.tenantId()),
    personKey: computed(() => store.actions.personKey()),
  })),
  withProps((store) => ({
    boardsResource: rxResource({
      params: resourceParams(() => ({ tenantId: store.tenantId(), userKey: store.currentUser()?.okey ?? '' })),
      stream: ({ params }) => store.boardService.list(params.tenantId).pipe(debugListLoaded<MarketplaceBoardModel>('MarketplaceStore.boards', store.currentUser())),
    }),
  })),
  withComputed((store) => {
    const boards = computed(() => store.boardsResource.value() ?? []);
    const board = computed(() => boards().find((b) => b.okey === store.boardKey()));
    return {
      boards,
      board,
      isBoardAdmin: computed(() => store.actions.isBoardAdmin(board())),
    };
  }),
  withProps((store) => ({
    listingsResource: rxResource({
      params: resourceParams(() => ({
        tenantId: store.tenantId(),
        boardKey: store.boardKey(),
        includeClosed: store.showClosed() && store.isBoardAdmin(),
      })),
      stream: ({ params }) => params.boardKey
        ? store.listingService.listOpen(params.tenantId, params.boardKey, params.includeClosed)
        : of([] as ListingModel[]),
    }),
    submittedResource: rxResource({
      params: resourceParams(() => ({ tenantId: store.tenantId(), boardKey: store.boardKey(), isBoardAdmin: store.isBoardAdmin() })),
      stream: ({ params }) => params.boardKey && params.isBoardAdmin
        ? store.listingService.listSubmitted(params.tenantId, params.boardKey)
        : of([] as ListingModel[]),
    }),
    myListingsResource: rxResource({
      params: resourceParams(() => ({ tenantId: store.tenantId(), personKey: store.personKey(), loadMine: store.loadMine() })),
      stream: ({ params }) => params.loadMine && params.personKey
        ? store.listingService.listMine(params.tenantId, params.personKey)
        : of([] as ListingModel[]),
    }),
  })),
  withComputed((store) => {
    const board = store.board;
    const listings = computed(() => store.listingsResource.value() ?? []);
    const submitted = computed(() => store.submittedResource.value() ?? []);
    const myListings = computed(() => store.myListingsResource.value() ?? []);
    const hasBothDirections = computed(() => (board()?.directions ?? []).length > 1);
    /** the board list or, for board admins, the review queue */
    const shownListings = computed(() => (store.showReview() && store.isBoardAdmin() ? submitted() : listings()));
    const filter = computed<ListingFilter>(() => ({
      searchTerm: store.searchTerm(),
      direction: hasBothDirections() ? store.direction() : '',
      categoryKey: store.categoryKey(),
      offerKind: store.offerKind(),
      onlyFree: store.onlyFree(),
    }));
    return {
      listings,
      submitted,
      myListings,
      hasBothDirections,
      shownListings,
      filteredListings: computed(() => filterListings(shownListings(), filter())),
      /** counted under every filter except the category itself, so the chips tell what a tap would show */
      categoryCounts: computed(() => countByCategory(filterListings(shownListings(), { ...filter(), categoryKey: '' }))),
      categoryList: computed(() => store.actions.categoryListOf(board())),
      categories: computed(() => store.actions.categoriesOf(board())),
      canPost: computed(() => store.actions.canPost(board())),
      isLoading: computed(() => store.boardsResource.isLoading() || store.listingsResource.isLoading()),
    };
  }),
  withProps((store) => ({
    /** the first image document of every listing on screen → its square imgix thumbnail, keyed by listing okey */
    coverResource: rxResource({
      params: resourceParams(() => [...store.listings(), ...store.submitted(), ...store.myListings()]
        .filter((l) => l.imageKeys?.length).map((l) => ({ okey: l.okey, imageKeys: l.imageKeys.slice(0, 1) }))),
      stream: ({ params }): Observable<Record<string, string>> => store.actions.coverUrls(params),
    }),
    /** «Meine Inserate»: the inquiries received per own listing (drafts never have any, ruling F8) */
    inquiriesResource: rxResource({
      params: resourceParams(() => ({
        tenantId: store.tenantId(),
        keys: store.myListings().filter((l) => l.state !== 'draft').map((l) => [l.okey, l.authorKey] as [string, string]),
      })),
      stream: ({ params }): Observable<Record<string, InquiryModel[]>> => {
        if (params.keys.length === 0) return of({});
        return combineLatest(params.keys.map(([listingKey, authorKey]) => store.inquiryService.listForListing(params.tenantId, listingKey, authorKey))).pipe(
          map((lists) => Object.fromEntries(params.keys.map(([listingKey], i) => [listingKey, lists[i]])))
        );
      },
    }),
  })),
  withComputed((store) => ({
    coverUrls: computed(() => store.coverResource.value() ?? {}),
    inquiriesByListing: computed(() => store.inquiriesResource.value() ?? {}),
  })),
  withMethods((store) => ({
    setBoardKey(boardKey: string): void {
      if (boardKey === store.boardKey()) return;
      patchState(store, { boardKey, categoryKey: '', offerKind: '', showClosed: false, showReview: false, direction: 'offer' });
    },
    setLoadMine(loadMine: boolean): void { patchState(store, { loadMine }); },
    setSearchTerm(searchTerm: string): void { patchState(store, { searchTerm }); },
    setDirection(direction: ListingDirection): void { patchState(store, { direction, categoryKey: '' }); },
    setCategoryKey(categoryKey: string): void { patchState(store, { categoryKey }); },
    setOfferKind(offerKind: string): void { patchState(store, { offerKind: offerKind === 'all' ? '' : (offerKind as OfferKind) }); },
    toggleOnlyFree(): void { patchState(store, { onlyFree: !store.onlyFree() }); },
    toggleShowClosed(): void { patchState(store, { showClosed: !store.showClosed() }); },
    toggleShowReview(): void { patchState(store, { showReview: !store.showReview() }); },

    /** the board of a listing, also for «Meine Inserate» where listings come from several boards */
    boardOf(listing: ListingModel): MarketplaceBoardModel | undefined {
      return store.boards().find((b) => b.okey === listing.boardKey);
    },

    async addListing(): Promise<void> {
      const board = store.board();
      if (board) await store.actions.add(board, store.direction());
    },

    async showActions(listing: ListingModel): Promise<void> {
      await store.actions.showActions(listing, this.boardOf(listing));
    },

    /** New board (tenant admins on the boards page) or the settings of the current one (board admins). */
    async editBoard(board?: MarketplaceBoardModel): Promise<void> {
      const isNew = !board;
      if (isNew ? !store.actions.isTenantAdmin() : !store.actions.isBoardAdmin(board)) return;
      const edited = board ?? Object.assign(new MarketplaceBoardModel(store.tenantId()), { owner: `tenant.${store.tenantId()}` });
      const modal = await store.modalController.create({ component: BoardEditModal, componentProps: { board: edited } });
      await modal.present();
      const { data, role } = await modal.onDidDismiss<MarketplaceBoardModel>();
      if (role !== 'confirm' || !data) return;
      if (isNew) await store.boardService.create(data, store.currentUser());
      else await store.boardService.update(data, store.currentUser());
    },

    /** «Neue Inserate melden» on the current board (phase B): on confirm, `active` saves the subscription, `!active` deletes it. */
    async editSubscription(): Promise<void> {
      const board = store.board();
      const personKey = store.personKey();
      if (!board?.okey || !personKey) return;
      const existing = await firstValueFrom(store.subscriptionService.readMine(store.tenantId(), board.okey, personKey));
      const boardDirections = board.directions ?? ['offer'];
      const subscription: SubscriptionFormModel = existing
        ? { active: true, directions: existing.directions.filter((d) => boardDirections.includes(d)), categoryKeys: existing.categoryKeys ?? [] }
        : { active: false, directions: [...boardDirections], categoryKeys: [] };
      const modal = await store.modalController.create({
        component: SubscriptionEditModal,
        componentProps: { subscription, board, categoryList: store.actions.categoryListOf(board) },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss<SubscriptionFormModel>();
      if (role !== 'confirm' || !data) return;
      if (!data.active) {
        if (existing) await store.subscriptionService.remove(existing);
        return;
      }
      const sub = existing ?? Object.assign(new MarketplaceSubscriptionModel(store.tenantId()), { personKey, boardKey: board.okey });
      await store.subscriptionService.save({ ...sub, directions: data.directions, categoryKeys: data.categoryKeys }, store.currentUser());
    },
  })),
);
