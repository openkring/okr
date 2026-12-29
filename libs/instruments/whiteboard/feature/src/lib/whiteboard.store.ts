import { computed, inject, Injector } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ActionSheetController, isPlatform, ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { catchError, combineLatest, map, Observable, of } from 'rxjs';

import { ChatStatusService, FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DrawingModel, WhiteboardCollection, WhiteboardItem, WhiteboardItemKind, WhiteboardModel } from '@okr/shared-models';
import {
  AlertService, AppNavigationService, copyToClipboard, createActionSheetButton, createActionSheetOptions, downloadFile, exportCsv, navigateByUrl,
} from '@okr/shared-util-angular';
import { debugItemLoaded, deepEqual, debugListLoaded, fill, getAvatarInfoForCurrentUser, getSvgIconUrl, nameMatches, publicAppOrigin } from '@okr/shared-util-core';

import { buildModelDeepLink } from '@okr/instruments-qr-code-util';
import { DrawingService } from '@okr/instruments-vectordraw-data-access';
import { WhiteboardService } from '@okr/instruments-whiteboard-data-access';
import { printImage, whiteboardToPng } from '@okr/instruments-whiteboard-ui';
import {
  boardFileName, boardListRows, boardMailLink, boardDrawingInherit, boardListQueries, boardRoleOptions, canEditBoard, createItem, createWhiteboard, getWhiteboardTemplate,
  isBoardContentManager, mergeBoards, WHITEBOARD_I18N_KEYS, WhiteboardDrawingView, whiteboardDrawingView, WhiteboardTemplate,
} from '@okr/instruments-whiteboard-util';

import { WhiteboardEditModal, WhiteboardEditResult } from './whiteboard-edit.modal';
import { WhiteboardItemEditModal } from './whiteboard-item-edit.modal';
import { WhiteboardTemplateInfoModal } from './whiteboard-template-info.modal';

/** Per device: everybody keeps adding notes in their own colour, also the next time they open a board. */
const NOTE_COLOR_KEY = 'okr.whiteboard.noteColor';

/** localStorage can throw (private mode, blocked site data): new notes then start in the default colour. */
function readNoteColor(): string {
  try {
    return localStorage.getItem(NOTE_COLOR_KEY) ?? '';
  } catch {
    return '';
  }
}

function rememberNoteColor(color: string): void {
  try {
    localStorage.setItem(NOTE_COLOR_KEY, color);
  } catch {
    /* not remembered: the next note starts in the default colour */
  }
}

/** Per device and board: turning the board on a phone must not turn it for everybody else. */
const rotatedKey = (whiteboardKey: string): string => `okr.whiteboard.rotated.${whiteboardKey}`;

function readRotated(whiteboardKey: string): boolean {
  try {
    return localStorage.getItem(rotatedKey(whiteboardKey)) === 'true';
  } catch {
    return false;
  }
}

function rememberRotated(whiteboardKey: string, rotated: boolean): void {
  try {
    if (rotated) localStorage.setItem(rotatedKey(whiteboardKey), 'true');
    else localStorage.removeItem(rotatedKey(whiteboardKey));
  } catch {
    /* not remembered: the board is upright again the next time */
  }
}

export type WhiteboardState = {
  whiteboardKey: string;
  isRotated: boolean; // the open board is turned by 90° on this device
  searchTerm: string;
};

const initialState: WhiteboardState = {
  whiteboardKey: '',
  isRotated: false,
  searchTerm: '',
};

export const WhiteboardStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    actionSheetController: inject(ActionSheetController),
    modelSelectService: inject(ModelSelectService),
    chatStatus: inject(ChatStatusService),
    injector: inject(Injector),
    alertService: inject(AlertService),
    whiteboardService: inject(WhiteboardService),
    drawingService: inject(DrawingService),
    i18nService: inject(I18nService),
    router: inject(Router),
    appNavigationService: inject(AppNavigationService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(WHITEBOARD_I18N_KEYS),
  })),
  withProps((store) => ({
    /**
     * The boards the user may see. Rules are not filters (ruling R6): a content manager lists the tenant, everybody
     * else sends one provable query per branch of the board rule (`boardListQueries`), merged here.
     */
    whiteboardsResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        const user = params.currentUser;
        const queries = boardListQueries(store.appStore.tenantId(), user?.personKey, user?.roles);
        const list$: Observable<WhiteboardModel[]> = queries.length === 0
          ? of([])
          : isBoardContentManager(user?.roles)
            ? store.firestoreService.searchData<WhiteboardModel>(WhiteboardCollection, queries[0], 'name', 'asc')
            : combineLatest(queries.map(q => store.firestoreService.searchData<WhiteboardModel>(WhiteboardCollection, q, 'none')))
                .pipe(map(lists => mergeBoards(lists)));
        return list$.pipe(debugListLoaded<WhiteboardModel>('WhiteboardStore.whiteboards', user));
      },
    }),

    whiteboardResource: rxResource({
      params: () => ({ whiteboardKey: store.whiteboardKey(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        const key = params.whiteboardKey;
        if (!key) return new Observable<WhiteboardModel>(() => { /* no-op: never emits while no key is set */ });
        return store.whiteboardService.read(key).pipe(
          debugItemLoaded('WhiteboardStore.whiteboard', params.currentUser),
        );
      },
    }),
  })),

  withComputed((state) => ({
    whiteboards: computed(() => state.whiteboardsResource.value() ?? []),
    isLoading: computed(() => state.whiteboardsResource.isLoading()),
    whiteboard: computed(() => state.whiteboardResource.value()),
    currentUser: computed(() => state.appStore.currentUser()),
    tenantId: computed(() => state.appStore.tenantId()),
    tags: computed(() => state.appStore.getTags('whiteboard')),
  })),

  withComputed((state) => ({
    /** the user may change the open board (items, name, rights) — mirrors the board rule */
    canEdit: computed(() => {
      const board = state.whiteboard();
      const user = state.currentUser();
      return !!board && canEditBoard(board, user?.personKey, user?.roles);
    }),
    /** the drawing keys on the open board, joined: a stable resource param (arrays are not value-compared) */
    drawingKeys: computed(() => [...new Set((state.whiteboard()?.items ?? [])
      .filter(item => item.kind === 'drawing' && !!item.drawingKey).map(item => item.drawingKey as string))].sort().join('|')),
  })),

  withProps((store) => ({
    /** the drawings on the open board by key; undefined value = absent or not readable (shows the «missing» note) */
    drawingsResource: rxResource({
      params: () => ({ keys: store.drawingKeys() }),
      stream: ({ params }) => {
        const keys = params.keys ? params.keys.split('|') : [];
        if (keys.length === 0) return of({} as Record<string, DrawingModel | undefined>);
        return combineLatest(keys.map(key => store.drawingService.read(key).pipe(
          catchError(() => of(undefined)),
          map(drawing => [key, drawing] as const),
        ))).pipe(map(entries => Object.fromEntries(entries) as Record<string, DrawingModel | undefined>));
      },
    }),
  })),

  withComputed((state) => ({
    /** what each drawing item shows (by drawingKey): SVG through imgix, the «missing» note, and whether it opens the editor */
    drawingViews: computed<Record<string, WhiteboardDrawingView>>(() => {
      const drawings = state.drawingsResource.value() ?? {};
      const opts = {
        boardEditable: state.canEdit(),
        currentUser: state.currentUser(),
        imgixBaseUrl: state.appStore.env.services.imgixBaseUrl,
        tenantId: state.tenantId(),
      };
      const views: Record<string, WhiteboardDrawingView> = {};
      for (const key of state.drawingKeys() ? state.drawingKeys().split('|') : []) {
        views[key] = whiteboardDrawingView(drawings[key], key in drawings, opts);
      }
      return views;
    }),
    filteredWhiteboards: computed(() =>
      state.whiteboards().filter(w => nameMatches(w.index, state.searchTerm())),
    ),
    /** The template of the currently open board (blank when none / unknown). */
    template: computed<WhiteboardTemplate>(() => getWhiteboardTemplate(state.whiteboard()?.templateKey ?? '')),
  })),

  withMethods((store) => ({
    setWhiteboardKey(whiteboardKey: string) { patchState(store, { whiteboardKey, isRotated: readRotated(whiteboardKey) }); },
    setSearchTerm(searchTerm: string) { patchState(store, { searchTerm }); },

    reload() {
      store.whiteboardsResource.reload();
      store.whiteboardResource.reload();
    },

    /*-------------------------- board CRUD --------------------------------*/
    async add(): Promise<void> {
      const currentUser = store.currentUser();
      if (!currentUser) return;
      const whiteboard = createWhiteboard(store.tenantId());
      // the rule fixes the author on create: a non content manager may only create his own board
      whiteboard.author = getAvatarInfoForCurrentUser(currentUser);
      await this.editMeta(whiteboard, false);
    },

    /** The (i) button: what the open board's template is for. */
    async showTemplateInfo(): Promise<void> {
      const modal = await store.modalController.create({
        component: WhiteboardTemplateInfoModal,
        componentProps: { template: store.template() },
      });
      await modal.present();
    },

    async editMeta(whiteboard: WhiteboardModel, readOnly = true): Promise<void> {
      const roles = store.appStore.getCategory('roles');
      const currentUser = store.currentUser();
      const modal = await store.modalController.create({
        component: WhiteboardEditModal,
        componentProps: {
          whiteboard, currentUser, readOnly,
          rotated: readRotated(whiteboard.okey),
          canRotate: !!whiteboard.okey && isPlatform('mobile'), // phones and tablets, an iPad included
          // R5: only roles the user holds, a public view role only for content managers; the board keeps showing its own
          viewRoles: boardRoleOptions(roles, 'view', currentUser, whiteboard.roleNeeded),
          editRoles: boardRoleOptions(roles, 'edit', currentUser, whiteboard.editRoleNeeded),
        },
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss<WhiteboardEditResult>();
      if (role === 'confirm' && data && !readOnly) {
        const edited = data.whiteboard;
        if (edited.okey) {
          rememberRotated(edited.okey, data.rotated);
          if (edited.okey === store.whiteboardKey()) patchState(store, { isRotated: data.rotated });
          if (deepEqual(edited, whiteboard)) return; // only turned: nothing to save for the others
        }
        if (edited.okey?.length === 0) {
          await store.whiteboardService.create(edited, store.currentUser());
        } else {
          await store.whiteboardService.update(edited, store.currentUser());
        }
        this.reload();
      }
    },

    async delete(whiteboard?: WhiteboardModel): Promise<void> {
      if (!whiteboard) return;
      const confirmed = await store.alertService.confirm(store.i18n.delete_confirm(), true);
      if (confirmed === true) {
        await store.whiteboardService.delete(whiteboard, store.currentUser());
        this.reload();
      }
    },

    /*-------------------------- print, export, share --------------------------------*/
    /** The open board as a picture. `templateTexts` = the resolved texts of its template. */
    async toImage(templateTexts: Record<string, string>): Promise<{ blob: Blob; isLandscape: boolean }> {
      return whiteboardToPng({
        items: store.whiteboard()?.items ?? [],
        template: store.template(),
        templateTexts,
        drawingViews: store.drawingViews(),
        iconUrl: name => getSvgIconUrl(store.appStore.env.services.imgixBaseUrl, name),
        drawingMissing: store.i18n.drawingMissing(),
      });
    },

    async print(templateTexts: Record<string, string>): Promise<void> {
      const board = store.whiteboard();
      if (!board) return;
      try {
        const { blob, isLandscape } = await this.toImage(templateTexts);
        await printImage(blob, board.name, isLandscape);
      } catch (error) {
        console.error('WhiteboardStore.print failed', error);
        await store.alertService.showToast(store.i18n.tools_exportError());
      }
    },

    /** Asks for the format: a picture (slides, documents) or the notes as a list (Excel). */
    async exportBoard(templateTexts: Record<string, string>): Promise<void> {
      const board = store.whiteboard();
      if (!board) return;
      const action = await this.chooseAction(store.i18n.tools_export(), [
        ['image', store.i18n.tools_exportImage(), 'image'],
        ['list', store.i18n.tools_exportList(), 'list'],
      ]);
      try {
        if (action === 'image') {
          const { blob } = await this.toImage(templateTexts);
          const url = URL.createObjectURL(blob);
          try {
            await downloadFile(url, `${boardFileName(board.name)}.png`);
          } finally {
            URL.revokeObjectURL(url);
          }
        } else if (action === 'list') {
          const rows = boardListRows(board, store.template(), templateTexts, {
            field: store.i18n.tools_exportField(),
            name: store.i18n.itemName_label(),
            description: store.i18n.description_label(),
            url: store.i18n.itemUrl_label(),
          });
          await exportCsv(rows, boardFileName(board.name), undefined, { feature: 'whiteboard', pii: false });
        }
      } catch (error) {
        console.error('WhiteboardStore.exportBoard failed', error);
        await store.alertService.showToast(store.i18n.tools_exportError());
      }
    },

    /** Offers the ways to pass on the link. The link gives no rights: who may open the board is set in its settings. */
    async share(): Promise<void> {
      const board = store.whiteboard();
      if (!board) return;
      const origin = publicAppOrigin(store.appStore.appConfig().appDomain, store.tenantId());
      const link = buildModelDeepLink(origin, 'whiteboard', board.okey);
      const text = fill(store.i18n.tools_shareText(), { name: board.name, link });
      // undefined = a tenant from before the feature list: every feature is on
      const hasChat = (store.appStore.appConfig().enabledFeatures?.includes('chat') ?? true)
        && !store.chatStatus.isEffectivelyBlocked(store.currentUser()?.personKey);
      const action = await this.chooseAction(store.i18n.tools_share(), [
        ['email', store.i18n.tools_shareEmail(), 'email'],
        ...(hasChat ? [['chat', store.i18n.tools_shareChat(), 'chatbubbles'] as [string, string, string]] : []),
        ['qrCode', store.i18n.tools_shareQrCode(), 'qrcode'],
        ['copy', store.i18n.tools_shareCopy(), 'copy'],
      ]);
      switch (action) {
        case 'email':
          window.location.href = boardMailLink(board.name, text); // the user's own mail program
          break;
        case 'chat': await this.sendByChat(text); break;
        case 'qrCode': {
          const { openQrCodeForModel } = await import('@okr/instruments-qr-code-feature');
          await openQrCodeForModel(store.modalController, { origin, modelType: 'whiteboard', okey: board.okey, caption: board.name });
          break;
        }
        case 'copy':
          try {
            await copyToClipboard(link);
            await store.alertService.showToast(store.i18n.tools_shareCopied());
          } catch (error) {
            console.error('WhiteboardStore.share: copying the link failed', error);
            await store.alertService.showToast(store.i18n.tools_shareCopyError());
          }
          break;
      }
    },

    /** A direct message to one person, after a confirmation. matrix-js-sdk is large: the chat lib is loaded only now. */
    async sendByChat(text: string): Promise<void> {
      const ownKey = store.currentUser()?.personKey;
      const person = await store.modelSelectService.selectPerson(undefined, {
        accountsFirst: store.tenantId(), excludeKeys: ownKey ? [ownKey] : [],
      });
      if (!person) return;
      const name = `${person.firstName} ${person.lastName}`.trim();
      if (!await store.alertService.confirm(fill(store.i18n.tools_shareConfirm(), { name }), true)) return;
      try {
        const { MatrixChatService } = await import('@okr/chat-data-access');
        const matrix = store.injector.get(MatrixChatService);
        await matrix.ensureInitialized();
        const room = await matrix.createDirectRoom(person.okey);
        await matrix.sendMessage(room.roomId, text);
        await store.alertService.showToast(store.i18n.tools_shareSent());
      } catch (error) {
        console.error('WhiteboardStore.sendByChat failed', error);
        await store.alertService.showToast(store.i18n.tools_shareError());
      }
    },

    /** An ActionSheet with the given rows (action, label, icon); the chosen action or undefined. */
    async chooseAction(title: string, rows: [string, string, string][]): Promise<string | undefined> {
      const imgixBaseUrl = store.appStore.env.services.imgixBaseUrl;
      const options = createActionSheetOptions(title);
      options.buttons.push(
        ...rows.map(([action, label, icon]) => createActionSheetButton(action, label, imgixBaseUrl, icon)),
        createActionSheetButton('cancel', store.i18n.cancel(), imgixBaseUrl, 'cancel'),
      );
      const sheet = await store.actionSheetController.create(options);
      await sheet.present();
      const { data } = await sheet.onDidDismiss();
      return data?.action === 'cancel' ? undefined : data?.action;
    },

    /*-------------------------- item operations (embedded array) --------------------------------*/
    /**
     * Persist a new item at (x, y) on the open board. A drawing is picked or created first («Zeichnung einfügen»);
     * a new one takes over the board's rights. An icon is picked from the icon collection. The pickers are loaded only now.
     */
    async addItem(kind: WhiteboardItemKind, x: number, y: number): Promise<void> {
      let board = store.whiteboard();
      if (!board) return;
      let drawingKey = '';
      if (kind === 'drawing') {
        const { openDrawingPicker } = await import('@okr/instruments-vectordraw-feature');
        const picked = await openDrawingPicker(store.modalController, boardDrawingInherit(board));
        if (!picked) return;
        drawingKey = picked.drawingKey;
        board = store.whiteboard(); // re-read: may have changed while the picker was open
        if (!board) return;
      }
      let icon = '';
      if (kind === 'icon') {
        icon = await this.pickIcon();
        if (!icon) return;
        board = store.whiteboard(); // re-read, see above
        if (!board) return;
      }
      const item = createItem(kind, x, y, '', drawingKey, readNoteColor(), icon);
      await store.whiteboardService.update({ ...board, items: [...board.items, item] }, store.currentUser());
    },

    /** The icon selector: first the set, then the icon. The name carries its set (`filetypes:pdf`); '' when cancelled. */
    async pickIcon(): Promise<string> {
      const { IconSelectModal } = await import('@okr/cms-icon-feature');
      const modal = await store.modalController.create({
        component: IconSelectModal,
        componentProps: { initialDir: 'icons' },
        cssClass: ['modal-narrow', 'modal-fixed-height'],
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss();
      return role === 'confirm' && typeof data === 'string' ? data : '';
    },

    /** Opens the drawing editor page for a drawing item; its back button returns to the board (navigation skill). */
    async openDrawing(item: WhiteboardItem): Promise<void> {
      const key = item.drawingKey;
      if (!key || !store.drawingViews()[key]?.canEdit) return;
      const url = `/drawing/${key}`;
      store.appNavigationService.resetLinkHistory(store.router.url);
      store.appNavigationService.pushLink(url);
      await navigateByUrl(store.router, url);
    },

    /** Persist a moved item — a single write of its new position (D4: written on pointerup). */
    async moveItem(key: string, x: number, y: number): Promise<void> {
      const board = store.whiteboard();
      if (!board) return;
      const items = board.items.map(it => it.key === key ? { ...it, x, y } : it);
      await store.whiteboardService.update({ ...board, items }, store.currentUser());
    },

    /** Persist a resized item — a single write of its new size on pointerup, like a move. */
    async resizeItem(key: string, w: number, h: number): Promise<void> {
      const board = store.whiteboard();
      if (!board) return;
      const items = board.items.map(it => it.key === key ? { ...it, w, h } : it);
      await store.whiteboardService.update({ ...board, items }, store.currentUser());
    },

    /** Open the per-item editor (edits a clone; live stream keeps the board fresh underneath). */
    async editItem(item: WhiteboardItem, readOnly = false): Promise<void> {
      const modal = await store.modalController.create({
        component: WhiteboardItemEditModal,
        componentProps: { item, readOnly },
      });
      modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role === 'confirm' && data?.kind === 'sticker') rememberNoteColor(data.color); // the next new note gets it too
      const board = store.whiteboard(); // re-read: may have changed while the modal was open
      if (!board) return;
      if (role === 'confirm' && data) {
        const items = board.items.map(it => it.key === data.key ? data : it);
        await store.whiteboardService.update({ ...board, items }, store.currentUser());
      } else if (role === 'delete') {
        const items = board.items.filter(it => it.key !== item.key);
        await store.whiteboardService.update({ ...board, items }, store.currentUser());
      }
    },
  })),
);
