import { computed, inject, Injectable, Injector } from '@angular/core';
import { Router } from '@angular/router';
import { ActionSheetController, ActionSheetOptions, ModalController, ToastController } from '@ionic/angular';
import { combineLatest, firstValueFrom, map, Observable, of } from 'rxjs';

import { UploadService } from '@okr/avatar-data-access';
import { ChatStatusService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CategoryItemModel, CategoryListModel, DocumentModelName, GroupModel, InquiryModel, LegacyListing, ListingDirection, ListingModel, MarketplaceBoardModel, ResourceModel } from '@okr/shared-models';
import { AlertService, copyToClipboardWithConfirmation, createActionSheetButton, createActionSheetDivider, createActionSheetOptions, lazyService, navigateByUrl, showToast } from '@okr/shared-util-angular';
import { chatBlockedAlertMessage, getImgixUrlWithAutoParams, hasRole, isChatBlockedError, sanitizeFileName, zurichStoreDateTime } from '@okr/shared-util-core';
import { isAdminMember } from '@okr/subject-group-util';
import { DocumentService } from '@okr/content-document-data-access';
import { InquiryService, ListingService, MarketplaceItemService, newListingKey } from '@okr/social-marketplace-data-access';
import { InquiryEmailModal, ListingEditModal, resolveMarketplaceI18n } from '@okr/social-marketplace-ui';
import {
  applyListingAction, canContact, getListingActions, getListingDmDraft, getListingPath, isBoardAdmin, ListingAction,
  MARKETPLACE_I18N_KEYS, MarketplaceActor, MarketplaceI18n, newMarketplaceItem,
} from '@okr/social-marketplace-util';

/** Card thumbnails: the first image of each shown listing, as a square imgix crop. */
const CARD_IMAGE_SIZE = 320;

/** What a listing action did, so the page can follow (e.g. leave the detail page after a remove). */
export type ListingActionOutcome = ListingAction | 'share' | 'cancel';

const ACTION_ICONS: Record<ListingAction, string> = {
  publish: 'send',
  submit: 'send',
  approve: 'checkbox-circle',
  reject: 'cancel-circle',
  reserve: 'lock-closed',
  unreserve: 'lock-open',
  close: 'archive',
  reopen: 'reload',
  edit: 'edit',
  remove: 'trash',
};

/**
 * The listing actions shared by the board list, the detail page and «Meine Inserate» (spec 1.183 §7, §8.2, §12):
 * who may do what (`getListingActions`), the ActionSheet, the edit modal with the image upload, the state
 * transitions, removing, sharing the link and both contact channels. The ui modals inject no store, so they are
 * imported statically (no store ↔ modal cycle; a mixed static/dynamic import of the ui lib fails module-boundaries lint).
 */
@Injectable({ providedIn: 'root' })
export class ListingActions {
  public readonly appStore = inject(AppStore);
  private readonly listingService = inject(ListingService);
  private readonly inquiryService = inject(InquiryService);
  private readonly itemService = inject(MarketplaceItemService);
  private readonly modelSelectService = inject(ModelSelectService);
  private readonly documentService = inject(DocumentService);
  private readonly uploadService = inject(UploadService);
  private readonly modalController = inject(ModalController);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly toastController = inject(ToastController);
  private readonly alertService = inject(AlertService);
  private readonly chatStatus = inject(ChatStatusService);
  private readonly router = inject(Router);
  // Lazy: a static import here would drag matrix-js-sdk into the first paint (spec 1.49, F1).
  private readonly matrixService = lazyService(inject(Injector), () => import('@okr/chat-data-access').then((m) => m.MatrixChatService));

  private readonly i18nSignals = inject(I18nService).translateAll(MARKETPLACE_I18N_KEYS);
  public readonly i18n = computed<MarketplaceI18n>(() => resolveMarketplaceI18n(this.i18nSignals));

  public readonly currentUser = computed(() => this.appStore.currentUser());
  public readonly personKey = computed(() => this.currentUser()?.personKey ?? '');
  public readonly isTenantAdmin = computed(() => hasRole('admin', this.currentUser()));
  /** okeys of the groups in which the caller is an admin — a board owned by such a group is theirs to run. */
  public readonly adminGroupKeys = computed(() =>
    this.appStore.allGroups().filter((g: GroupModel) => isAdminMember(g, this.personKey())).map((g: GroupModel) => g.okey));

  private get imgixBaseUrl(): string {
    return this.appStore.env.services.imgixBaseUrl;
  }

  /*------------------------------- who may do what ----------------------------------------*/
  public isBoardAdmin(board: MarketplaceBoardModel | undefined): boolean {
    return !!board && isBoardAdmin(board, this.isTenantAdmin(), this.adminGroupKeys());
  }

  public actorsOf(listing: ListingModel, board: MarketplaceBoardModel): MarketplaceActor[] {
    const actors: MarketplaceActor[] = ['member'];
    if (listing.authorKey && listing.authorKey === this.personKey()) actors.push('author');
    if (this.isBoardAdmin(board)) actors.push('boardAdmin');
    return actors;
  }

  public canPost(board: MarketplaceBoardModel | undefined): boolean {
    return !!board && hasRole(board.postingRole ?? 'registered', this.currentUser());
  }

  public canContact(listing: ListingModel | undefined): boolean {
    return !!listing && !!this.personKey() && canContact(listing, this.personKey());
  }

  /** The board's category list: `categoryListKey` names it by okey or by name; '' = no categories. */
  public categoryListOf(board: MarketplaceBoardModel | undefined): CategoryListModel | undefined {
    const key = board?.categoryListKey;
    if (!key) return undefined;
    return this.appStore.allCategories().find((c) => c.okey === key) ?? this.appStore.tryGetCategory(key);
  }

  public categoriesOf(board: MarketplaceBoardModel | undefined): CategoryItemModel[] {
    return this.categoryListOf(board)?.items ?? [];
  }

  /** The absolute imgix URL of an image document's storage path (thumbnail-sized when width/height are given). */
  public imageUrl(fullPath: string | undefined, size?: number): string {
    if (!fullPath) return '';
    const params = size ? `auto=format,compress,enhance&fit=crop&w=${size}&h=${size}` : undefined;
    return `${this.imgixBaseUrl}/${getImgixUrlWithAutoParams(fullPath, params)}`;
  }

  /** The card thumbnail (first picture, square imgix crop) of each listing that has one, keyed by listing okey. */
  public coverUrls(listings: Pick<ListingModel, 'okey' | 'imageKeys'>[]): Observable<Record<string, string>> {
    const covers = listings.filter((l) => l.imageKeys?.length).map((l) => [l.okey, l.imageKeys[0]] as [string, string]);
    if (covers.length === 0) return of({});
    return combineLatest(covers.map(([, docKey]) => this.documentService.read(docKey))).pipe(
      map((docs) => Object.fromEntries(covers.map(([listingKey], i) => [listingKey, this.imageUrl(docs[i]?.fullPath, CARD_IMAGE_SIZE)])))
    );
  }

  public listingLink(listing: ListingModel): string {
    return this.appStore.appOrigin().replace(/\/+$/, '') + getListingPath(listing.boardKey, listing.okey);
  }

  /*------------------------------- ActionSheet ----------------------------------------*/
  /** Offers the caller's actions on a listing plus «Link teilen» and runs the chosen one. */
  public async showActions(listing: ListingModel, board: MarketplaceBoardModel | undefined): Promise<ListingActionOutcome> {
    const i18n = this.i18n();
    const options: ActionSheetOptions = createActionSheetOptions(listing.title || i18n.page_as_title);
    const actions = board ? getListingActions(listing, board, this.actorsOf(listing, board)) : [];
    for (const action of actions) {
      // 'listing.delete' gets the destructive role from createActionSheetButton
      const name = action === 'remove' ? 'listing.delete' : `listing.${action}`;
      options.buttons.push(createActionSheetButton(name, this.actionLabel(action, i18n), this.imgixBaseUrl, ACTION_ICONS[action]));
    }
    // D11: a board admin may show a club resource as the listing's item, or go back to the listing's own item
    const itemActions = board && this.isBoardAdmin(board) && listing.okey;
    if (itemActions) {
      if (actions.length > 0) options.buttons.push(createActionSheetDivider());
      options.buttons.push(createActionSheetButton('listing.linkItem', i18n.action_link_item, this.imgixBaseUrl, 'resource'));
      if (listing.resourceKey && listing.resourceKey !== listing.okey) {
        options.buttons.push(createActionSheetButton('listing.ownItem', i18n.action_own_item, this.imgixBaseUrl, 'reload'));
      }
    }
    if (listing.state === 'open' || listing.state === 'reserved') {
      if (actions.length > 0 || itemActions) options.buttons.push(createActionSheetDivider());
      options.buttons.push(createActionSheetButton('listing.share', i18n.action_share_link, this.imgixBaseUrl, 'link'));
    }
    if (options.buttons.length === 0) return 'cancel';
    options.buttons.push(createActionSheetButton('cancel', i18n.action_cancel, this.imgixBaseUrl, 'cancel'));

    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    const chosen: string | undefined = data?.action;
    if (!chosen || chosen === 'cancel') return 'cancel';
    if (chosen === 'listing.share') {
      await this.shareLink(listing);
      return 'share';
    }
    if (board && (chosen === 'listing.linkItem' || chosen === 'listing.ownItem')) {
      return (await this.setItem(listing, board, chosen === 'listing.linkItem')) ? 'edit' : 'cancel';
    }
    const action = (chosen === 'listing.delete' ? 'remove' : chosen.slice('listing.'.length)) as ListingAction;
    if (!board) return 'cancel';
    return (await this.run(listing, board, action)) ? action : 'cancel';
  }

  private actionLabel(action: ListingAction, i18n: MarketplaceI18n): string {
    const labels: Record<ListingAction, string> = {
      publish: i18n.action_publish,
      submit: i18n.action_submit,
      approve: i18n.action_approve,
      reject: i18n.action_reject,
      reserve: i18n.action_reserve,
      unreserve: i18n.action_unreserve,
      close: i18n.action_close,
      reopen: i18n.action_reopen,
      edit: i18n.action_edit,
      remove: i18n.action_remove,
    };
    return labels[action];
  }

  /** Runs one action; false when the user backed out (cancelled modal or confirm). */
  public async run(listing: ListingModel, board: MarketplaceBoardModel, action: ListingAction): Promise<boolean> {
    switch (action) {
      case 'edit':
        return this.edit(listing, board);
      case 'remove':
        return this.remove(listing);
      default:
        await this.listingService.update(applyListingAction(listing, action, zurichStoreDateTime()), board, this.currentUser());
        return true;
    }
  }

  /*------------------------------- create / edit ----------------------------------------*/
  /** A new listing on the board, authored by the caller; `direction` (the list's segment) when the board takes it. */
  public async add(board: MarketplaceBoardModel, direction?: ListingDirection): Promise<boolean> {
    const user = this.currentUser();
    if (!user || !this.canPost(board)) return false;
    const listing = new ListingModel(this.appStore.tenantId());
    listing.boardKey = board.okey;
    const directions = board.directions ?? ['offer'];
    listing.direction = direction && directions.includes(direction) ? direction : (directions[0] ?? 'offer');
    listing.offerKind = board.offerKinds?.[0] ?? 'sell';
    listing.handover = board.handovers?.[0] ?? 'pickup';
    listing.authorKey = user.personKey;
    listing.authorName = `${user.firstName} ${user.lastName}`.trim();
    listing.state = 'draft';
    // the okey is chosen now so the listing and its own item (resources/<okey>, D11) share it from the first write
    listing.okey = newListingKey();
    listing.resourceKey = listing.okey;
    return this.edit(listing, board, true);
  }

  /** Board admin (D11): link a club resource as the listing's item, or reset to the listing's own item. */
  private async setItem(listing: ListingModel, board: MarketplaceBoardModel, link: boolean): Promise<boolean> {
    let resourceKey = listing.okey;
    if (link) {
      const resource = await this.modelSelectService.selectResource(undefined, this.i18n().action_link_item);
      if (!resource?.okey) return false;
      resourceKey = resource.okey;
    }
    await this.listingService.update({ ...listing, resourceKey }, board, this.currentUser());
    return true;
  }

  /**
   * Opens the edit modal. The form writes `state` 'open' or 'draft' from the publish/draft choice; 'open' becomes
   * `submitted` on a board with approval (`applyListingAction` submit/publish, which also sets `openedAt`).
   * New pictures are uploaded as DocumentModels with `folderKeys = ['listing.<okey>']` and appended to `imageKeys`.
   */
  public async edit(listing: ListingModel, board: MarketplaceBoardModel, isNew = false): Promise<boolean> {
    // D11: a listing from before items (resourceKey '') gets its own item on this edit, seeded from the legacy properties
    const prepared: ListingModel = listing.resourceKey ? listing : { ...listing, resourceKey: listing.okey };
    const { item, linkedItem } = await this.itemsOf(prepared, isNew);
    const modal = await this.modalController.create({
      component: ListingEditModal,
      componentProps: {
        listing: prepared,
        item,
        linkedItem,
        board,
        categories: this.categoriesOf(board),
        imageUrls: await this.imageUrlsOf(listing.imageKeys ?? []),
      },
    });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<{ listing: ListingModel; item: ResourceModel; files: File[] }>();
    if (role !== 'confirm' || !data) return false;
    const saved = await this.save(listing, data.listing, data.files ?? [], board, isNew);
    // after the listing: the item rule reads the listing (resourceKey, author) — D11
    if (saved) await this.itemService.save(data.item, saved, this.currentUser());
    return true;
  }

  /** The listing's own item (read, or a new one) and, when a board admin linked a club resource, that resource. */
  private async itemsOf(listing: ListingModel, isNew: boolean): Promise<{ item: ResourceModel; linkedItem?: ResourceModel }> {
    const fresh = (): ResourceModel => {
      const item = newMarketplaceItem(listing);
      item.data = [...((listing as LegacyListing).properties ?? [])];
      return item;
    };
    if (isNew || !listing.okey) return { item: fresh() };
    if (listing.resourceKey !== listing.okey) {
      const linkedItem = await firstValueFrom(this.itemService.read(listing.resourceKey), { defaultValue: undefined }).catch(() => undefined);
      return { item: fresh(), linkedItem };
    }
    const own = await firstValueFrom(this.itemService.read(listing.okey), { defaultValue: undefined }).catch(() => undefined);
    return { item: own ?? fresh() };
  }

  /** Writes the listing; returns it as stored (with its okey), or undefined when the create failed. */
  private async save(original: ListingModel, edited: ListingModel, files: File[], board: MarketplaceBoardModel, isNew: boolean): Promise<ListingModel | undefined> {
    const user = this.currentUser();
    const now = zurichStoreDateTime();
    // only a draft offers the publish/draft choice; any other state keeps what it was
    const publish = original.state === 'draft' && edited.state === 'open';
    let target: ListingModel = { ...edited, state: original.state };

    if (isNew || !original.okey) {
      // pictures need the okey for their folder: create the draft first, then upload and publish in one update
      const draft = { ...target, state: 'draft' as const };
      if (files.length === 0) {
        const created = publish ? this.publish(draft, board, now) : draft;
        const key = await this.listingService.create(created, board, user);
        return key ? { ...created, okey: key, tenants: [...board.tenants] } : undefined;
      }
      const key = await this.listingService.create(draft, board, user);
      if (!key) return undefined;
      target = { ...draft, okey: key };
    }
    target.imageKeys = [...(target.imageKeys ?? []), ...(await this.uploadImages(target.okey, files))];
    if (publish) target = this.publish(target, board, now);
    await this.listingService.update(target, board, user);
    return { ...target, tenants: [...board.tenants] };
  }

  private publish(listing: ListingModel, board: MarketplaceBoardModel, now: string): ListingModel {
    return applyListingAction(listing, board.requiresApproval ? 'submit' : 'publish', now);
  }

  /** The comment-list upload pattern; returns the okeys of the new image documents in upload order. */
  private async uploadImages(listingKey: string, files: File[]): Promise<string[]> {
    const user = this.currentUser();
    if (!user || files.length === 0) return [];
    const keys: string[] = [];
    const basePath = `tenant/${this.appStore.tenantId()}/${DocumentModelName}`;
    for (const file of files) {
      // the listing key and a timestamp keep two «image.jpg» from overwriting each other (imgix caches by path)
      const fullPath = `${basePath}/${listingKey}-${Date.now()}-${sanitizeFileName(file.name)}`;
      const downloadUrl = await this.uploadService.uploadFile(file, fullPath, file.name);
      if (!downloadUrl) continue;
      const doc = await this.documentService.getDocumentFromFile(file, fullPath);
      doc.folderKeys = [`listing.${listingKey}`];
      doc.authorKey = user.personKey;
      doc.authorName = `${user.firstName} ${user.lastName}`.trim();
      doc.priorVersionKey = '';
      doc.version = '1.0';
      const key = await this.documentService.create(doc, user);
      if (key) keys.push(key);
    }
    return keys;
  }

  /**
   * imgix thumbnails of the listing's image documents, keyed by document okey (for the edit form). Read in
   * parallel; a missing or unreadable document is skipped, so the modal still opens.
   */
  private async imageUrlsOf(imageKeys: string[]): Promise<Record<string, string>> {
    const docs = await Promise.all(imageKeys.map((key) =>
      firstValueFrom(this.documentService.read(key), { defaultValue: undefined }).catch(() => undefined)));
    const urls: Record<string, string> = {};
    imageKeys.forEach((key, i) => {
      const fullPath = docs[i]?.fullPath;
      if (fullPath) urls[key] = this.imageUrl(fullPath, 160);
    });
    return urls;
  }

  /*------------------------------- remove / share ----------------------------------------*/
  public async remove(listing: ListingModel): Promise<boolean> {
    const confirmed = await this.alertService.confirm(this.i18n().page_remove_confirm, true);
    if (!confirmed) return false;
    await this.listingService.remove(listing, this.currentUser());
    return true;
  }

  public async shareLink(listing: ListingModel): Promise<void> {
    await copyToClipboardWithConfirmation(this.toastController, this.listingLink(listing), this.i18n().page_link_copied);
  }

  /*------------------------------- contact (spec 1.183 §8.2) ----------------------------------------*/
  /**
   * «Nachricht»: the direct room with the author, the first message pre-filled as the room's draft
   * (`localStorage['chat-draft:<roomId>']`, which the message input restores), and an inquiry with
   * `channel: 'dm'` and no text, for the statistics.
   */
  public async contactByDm(listing: ListingModel): Promise<void> {
    if (!this.canContact(listing)) return;
    if (this.chatStatus.isEffectivelyBlocked(this.personKey())) {
      await this.showChatBlockedNotice();
      return;
    }
    try {
      const matrix = await this.matrixService();
      await matrix.ensureInitialized();
      const room = await matrix.createDirectRoom(listing.authorKey);
      const draft = getListingDmDraft(this.i18n().page_dm_draft, listing.title, this.listingLink(listing));
      try { localStorage.setItem(`chat-draft:${room.roomId}`, draft); } catch { /* private mode: open the DM without a draft */ }
      // statistics only: a failed write must not keep the caller from the chat
      if (!(await this.writeInquiry(listing, 'dm', ''))) console.error('ListingActions.contactByDm: inquiry not written', listing.okey);
      await navigateByUrl(this.router, '/private/chat/c-contentpage', { selectedRoom: room.roomId });
    } catch (error) {
      if (isChatBlockedError(error, this.chatStatus.isEffectivelyBlocked(this.personKey()))) {
        await this.showChatBlockedNotice();
        return;
      }
      console.error('ListingActions.contactByDm: failed', error);
      await showToast(this.toastController, this.i18n().page_chat_failed);
    }
  }

  /** «E-Mail»: the message goes into an inquiry with `channel: 'email'`; the trigger relays it (spec 1.183 §8.2). */
  public async contactByEmail(listing: ListingModel, board: MarketplaceBoardModel): Promise<void> {
    if (!this.canContact(listing) || !board.allowEmailContact) return;
    const modal = await this.modalController.create({ component: InquiryEmailModal });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<string>();
    if (role !== 'confirm' || !data) return;
    const written = await this.writeInquiry(listing, 'email', data);
    await showToast(this.toastController, written ? this.i18n().page_inquiry_sent : this.i18n().page_inquiry_failed);
  }

  /** true when the inquiry was stored (createModel swallows its errors and returns no key). */
  private async writeInquiry(listing: ListingModel, channel: 'dm' | 'email', message: string): Promise<boolean> {
    const user = this.currentUser();
    if (!user) return false;
    const inquiry = new InquiryModel(this.appStore.tenantId());
    inquiry.tenants = [...listing.tenants];
    inquiry.boardKey = listing.boardKey;
    inquiry.listingKey = listing.okey;
    inquiry.listingAuthorKey = listing.authorKey;
    inquiry.senderKey = user.personKey;
    inquiry.senderName = `${user.firstName} ${user.lastName}`.trim();
    inquiry.message = message;
    inquiry.channel = channel;
    try {
      return !!(await this.inquiryService.create(inquiry, user));
    } catch (error) {
      console.error('ListingActions.writeInquiry: failed', error);
      return false;
    }
  }

  private async showChatBlockedNotice(): Promise<void> {
    const i18n = this.i18n();
    await this.alertService.notify(i18n.page_chat_blocked_title, chatBlockedAlertMessage(this.chatStatus.message(), i18n.page_chat_blocked_default));
  }
}
