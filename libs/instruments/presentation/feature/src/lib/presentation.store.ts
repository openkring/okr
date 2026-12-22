import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { Observable } from 'rxjs';

import { FILE_SOURCE_PICKER, FilePreset } from '@okr/shared-config';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DocumentModel, PresentationItem, PresentationItemKind, PresentationModel, PresentationStop, PresentationStopKind } from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';
import { debugItemLoaded, debugListLoaded, getAvatarInfoForCurrentUser, nameMatches } from '@okr/shared-util-core';

import { SectionSelectModal } from '@okr/cms-section-feature';
import { PresentationService } from '@okr/instruments-presentation-data-access';
import {
  canEditPresentation, createItem, createPresentation, createStop, moveStop as moveStopInPath, nextZ, PRESENTATION_I18N_KEYS, Rect, removeItem,
} from '@okr/instruments-presentation-util';

export type PresentationState = {
  presentationKey: string;
  searchTerm: string;
};

const initialState: PresentationState = {
  presentationKey: '',
  searchTerm: '',
};

/** A copy of the presentation with `patch` applied; never mutates the streamed value. */
function withChanges(p: PresentationModel, patch: Partial<PresentationModel>): PresentationModel {
  return Object.assign(createPresentation(p.tenants[0] ?? ''), p, patch);
}

/** The settings the meta modal edits — everything but the canvas (items, stops), which may have changed meanwhile. */
function metaOf(p: PresentationModel): Partial<PresentationModel> {
  return {
    name: p.name, index: p.index, tags: p.tags, notes: p.notes, description: p.description, author: p.author,
    isPublished: p.isPublished, autoAdvance: p.autoAdvance, defaultDwellMs: p.defaultDwellMs, loop: p.loop,
    background: p.background, isArchived: p.isArchived,
  };
}

const VIDEO_EXTENSIONS = ['mp4', 'mov'];

/** A stored document the player can show as a video: a `video/*` mime type, or an .mp4/.mov file. */
export function isVideoDocument(doc: Pick<DocumentModel, 'mimeType' | 'fullPath'>): boolean {
  if (doc.mimeType?.toLowerCase().startsWith('video/')) return true;
  const ext = (doc.fullPath ?? '').split('?')[0].split('.').pop()?.toLowerCase() ?? '';
  return VIDEO_EXTENSIONS.includes(ext);
}

/** What an «add content» pick put on the item: the media reference, and a caption or title. */
type PickedContent = Pick<PresentationItem, 'refKey' | 'url' | 'text'>;

/**
 * Component-provided store of the Präsentation instrument: the list (editors see all, everybody else only the
 * published ones), the open presentation (streamed live) and every edit of it.
 *
 * Every write reads `presentation()` **at write time** and applies exactly one change to it (whiteboard pattern):
 * a modal or a picker may stay open for a while, and the live stream keeps the document fresh underneath, so a
 * change somebody else made meanwhile (a new stop, a moved item) is never written back over.
 */
export const PresentationStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    presentationService: inject(PresentationService),
    i18nService: inject(I18nService),
    filePicker: inject(FILE_SOURCE_PICKER, { optional: true }),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(PRESENTATION_I18N_KEYS),
  })),
  withComputed((store) => ({
    currentUser: computed(() => store.appStore.currentUser()),
    tenantId: computed(() => store.appStore.tenantId()),
    canEdit: computed(() => canEditPresentation(store.appStore.currentUser())),
  })),
  withProps((store) => ({
    presentationsResource: rxResource({
      params: () => ({ canEdit: store.canEdit(), currentUser: store.currentUser() }),
      stream: ({ params }) =>
        store.presentationService.list(params.canEdit).pipe(
          debugListLoaded<PresentationModel>('PresentationStore.presentations', params.currentUser),
        ),
    }),
    presentationResource: rxResource({
      params: () => ({ presentationKey: store.presentationKey(), currentUser: store.currentUser() }),
      stream: ({ params }) => {
        const key = params.presentationKey;
        if (!key) return new Observable<PresentationModel | undefined>(() => { /* never emits while no key is set */ });
        return store.presentationService.read(key).pipe(debugItemLoaded('PresentationStore.presentation', params.currentUser));
      },
    }),
  })),
  withComputed((store) => ({
    presentations: computed(() => store.presentationsResource.value() ?? []),
    isLoading: computed(() => store.presentationsResource.isLoading()),
    presentation: computed(() => store.presentationResource.value()),
  })),
  withComputed((store) => ({
    filteredPresentations: computed(() => store.presentations().filter(p => nameMatches(p.index, store.searchTerm()))),
  })),

  withMethods((store) => {
    /** Writes one change onto the presentation as it is NOW (never onto a copy taken before a modal opened). Quiet: no toast, comment or activity per canvas edit. */
    async function writeLatest(change: (p: PresentationModel) => PresentationModel): Promise<void> {
      const latest = store.presentation();
      if (!latest || !store.canEdit()) return;
      await store.presentationService.updateCanvas(change(latest));
    }

    /** A toast for a pick that places nothing (the user always learns why nothing appeared). */
    async function ignorePick(message: string): Promise<undefined> {
      await store.alertService.showToast(message);
      return undefined;
    }

    /**
     * Asks the app's picker for stored content: only the storage source is offered, because the canvas
     * places a reference to a stored file (an upload from the device has no reference yet). A video is
     * picked as a document and accepted only when it is an MP4/MOV video. Undefined when nothing is placed.
     */
    async function pickMedia(kind: 'image' | 'video' | 'document'): Promise<PickedContent | undefined> {
      if (!store.filePicker) return ignorePick(store.i18n.pickEmpty());
      const preset: FilePreset = kind === 'image' ? 'image' : 'document';
      const result = await store.filePicker.pick({ preset, sources: ['storage'], multiple: false, storage: 'reference' });
      switch (result.kind) {
        case 'none':
          return undefined; // the user cancelled the picker
        case 'images': {
          const image = result.images[0];
          if (kind !== 'image' || !image?.url) return ignorePick(store.i18n.pickEmpty());
          return { refKey: '', url: image.url, text: '' };
        }
        case 'documents': {
          const doc = result.documents[0];
          if (!doc) return ignorePick(store.i18n.pickEmpty());
          if (kind === 'video' && !isVideoDocument(doc)) return ignorePick(store.i18n.pickNoVideo());
          return { refKey: doc.okey, url: doc.url ?? '', text: doc.title ?? '' };
        }
        case 'files':
          return ignorePick(store.i18n.pickNotStored());
        default:
          return ignorePick(store.i18n.pickEmpty());
      }
    }

    async function pickSection(): Promise<PickedContent | undefined> {
      const modal = await store.modalController.create({ component: SectionSelectModal, cssClass: 'modal-fullscreen' });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<string>();
      return role === 'confirm' && data ? { refKey: data, url: '', text: '' } : undefined;
    }

    return {
      setPresentationKey(presentationKey: string): void { patchState(store, { presentationKey }); },
      setSearchTerm(searchTerm: string): void { patchState(store, { searchTerm }); },

      reload(): void {
        store.presentationsResource.reload();
        store.presentationResource.reload();
      },

      /*-------------------------- presentation CRUD --------------------------------*/
      async add(): Promise<void> {
        if (!store.canEdit()) return;
        const fresh = createPresentation(store.tenantId());
        const user = store.currentUser();
        fresh.author = user ? getAvatarInfoForCurrentUser(user) : undefined;
        await this.editMeta(fresh);
      },

      /** The settings modal (name, description, publishing, auto-advance, background, tags). */
      async editMeta(p: PresentationModel): Promise<void> {
        const readOnly = !store.canEdit();
        const { PresentationEditModal } = await import('./presentation-edit.modal');
        const modal = await store.modalController.create({
          component: PresentationEditModal,
          componentProps: { presentation: p, currentUser: store.currentUser(), readOnly },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<PresentationModel>();
        if (role !== 'confirm' || !data || readOnly) return;
        if (!data.okey) {
          await store.presentationService.create(data, store.currentUser());
        } else {
          // the canvas may have changed while the settings were open: keep its latest items and stops
          // (the list never opens one presentation, so there the latest version comes from the list stream)
          const latest = store.presentation()?.okey === data.okey
            ? store.presentation()
            : store.presentations().find(x => x.okey === data.okey);
          const merged = latest ? withChanges(latest, metaOf(data)) : data;
          await store.presentationService.update(merged, store.currentUser());
        }
        this.reload();
      },

      async delete(p: PresentationModel): Promise<void> {
        if (!store.canEdit()) return;
        const confirmed = await store.alertService.confirm(store.i18n.delete_confirm(), true);
        if (confirmed !== true) return;
        await store.presentationService.delete(p, store.currentUser());
        this.reload();
      },

      /*-------------------------- canvas items --------------------------------*/
      /**
       * Places new content with its top-left at (x, y). Text and frame are placed at once; image, video and
       * file go through the app's picker, a section through the section picker. Nothing is written when the
       * user picks nothing.
       */
      async addContent(kind: PresentationItemKind, x: number, y: number): Promise<void> {
        if (!store.presentation() || !store.canEdit()) return;
        let picked: PickedContent | undefined = { refKey: '', url: '', text: '' };
        switch (kind) {
          case 'image':
          case 'video':
          case 'document': picked = await pickMedia(kind); break;
          case 'section': picked = await pickSection(); break;
        }
        if (!picked) return;
        const content = picked;
        await writeLatest(p => {
          const item = { ...createItem(kind, x, y, nextZ(p.items)), ...content };
          return withChanges(p, { items: [...p.items, item] });
        });
      },

      /** A drag ended: one write of the item's new top-left. */
      async moveItem(key: string, x: number, y: number): Promise<void> {
        await writeLatest(p => withChanges(p, { items: p.items.map(it => it.key === key ? { ...it, x, y } : it) }));
      },

      /** A resize ended: one write of the item's new size. */
      async resizeItem(key: string, w: number, h: number): Promise<void> {
        await writeLatest(p => withChanges(p, { items: p.items.map(it => it.key === key ? { ...it, w, h } : it) }));
      },

      /** The item modal edits a clone; role 'delete' removes the item together with every stop that frames it. */
      async editItem(item: PresentationItem): Promise<void> {
        const readOnly = !store.canEdit();
        const { PresentationItemEditModal } = await import('./presentation-item-edit.modal');
        const modal = await store.modalController.create({
          component: PresentationItemEditModal,
          componentProps: { item, readOnly },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<PresentationItem>();
        if (readOnly) return;
        if (role === 'confirm' && data) {
          await writeLatest(p => withChanges(p, { items: p.items.map(it => it.key === data.key ? data : it) }));
        } else if (role === 'delete') {
          if (await store.alertService.confirm(store.i18n.deleteItem_confirm(), true) !== true) return;
          await writeLatest(p => removeItem(p, item.key));
        }
      },

      /*-------------------------- path (stops) --------------------------------*/
      /** Appends a stop: an item stop frames `itemKey`, a viewport stop takes `rect`, an overview stop the whole canvas. */
      async addStop(kind: PresentationStopKind, itemKey?: string, rect?: Rect): Promise<void> {
        if (kind === 'item' && !itemKey) return;
        if (kind === 'viewport' && !rect) return;
        const stop = createStop(kind, itemKey);
        if (kind === 'viewport' && rect) {
          Object.assign(stop, { x: rect.x, y: rect.y, w: rect.w, h: rect.h, rotation: rect.rotation ?? 0 });
        }
        await writeLatest(p => withChanges(p, { stops: [...p.stops, stop] }));
      },

      /** The stop modal edits a clone; role 'delete' removes the stop from the path. */
      async editStop(stop: PresentationStop): Promise<void> {
        const readOnly = !store.canEdit();
        const { PresentationStopEditModal } = await import('./presentation-stop-edit.modal');
        const modal = await store.modalController.create({
          component: PresentationStopEditModal,
          componentProps: { stop, readOnly },
        });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<PresentationStop>();
        if (readOnly) return;
        if (role === 'confirm' && data) {
          await writeLatest(p => withChanges(p, { stops: p.stops.map(s => s.key === data.key ? data : s) }));
        } else if (role === 'delete') {
          if (await store.alertService.confirm(store.i18n.deleteStop_confirm(), true) !== true) return;
          await writeLatest(p => withChanges(p, { stops: p.stops.filter(s => s.key !== stop.key) }));
        }
      },

      /** Reorders the path: the stop at `from` moves to `to`. */
      async moveStop(from: number, to: number): Promise<void> {
        await writeLatest(p => withChanges(p, { stops: moveStopInPath(p.stops, from, to) }));
      },
    };
  }),
);
