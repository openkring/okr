import { computed, effect, inject, untracked } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ModalController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { combineLatest, map, Observable, of } from 'rxjs';

import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { MindmapCollection, MindmapModel, MindmapNode } from '@okr/shared-models';
import { AlertService, AppNavigationService, navigateByUrl, resourceParams } from '@okr/shared-util-angular';
import { debugItemLoaded, debugListLoaded, fill, getAvatarInfoForCurrentUser, nameMatches } from '@okr/shared-util-core';

import { MindmapService } from '@okr/instruments-mindmap-data-access';
import {
  addChild, AddedNode, addSibling, childrenOf, createMindmap, deleteNode, descendantKeys, isMindmap, MINDMAP_I18N_KEYS, MINDMAP_MAX_NODES, mindmapFits,
  MindmapSaver, moveNode, nameRoot, nodeByKey, normalizeNodes, patchNode, selectionAfterDelete, shownKey, toggleCollapsed,
} from '@okr/instruments-mindmap-util';
import { DrawingHistory } from '@okr/instruments-vectordraw-util';
import { boardListQueries, boardRoleOptions, isBoardContentManager, mergeBoards } from '@okr/instruments-whiteboard-util';

const SAVE_DELAY_MS = 1000;

export interface MindmapWork {
  map: MindmapModel | undefined;
  nodes: readonly MindmapNode[];
}

export type MindmapState = {
  searchTerm: string;
  mindmapKey: string;
  /** the topics on screen: the working copy, saved shortly after each change */
  nodes: readonly MindmapNode[];
  selectedKey: string;
  canUndo: boolean;
  canRedo: boolean;
};

export const initialState: MindmapState = {
  searchTerm: '',
  mindmapKey: '',
  nodes: [],
  selectedKey: '',
  canUndo: false,
  canRedo: false,
};

export const MindmapStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    mindmapService: inject(MindmapService),
    firestoreService: inject(FirestoreService),
    modalController: inject(ModalController),
    alertService: inject(AlertService),
    appNavigationService: inject(AppNavigationService),
    router: inject(Router),
    i18n: inject(I18nService).translateAll(MINDMAP_I18N_KEYS),
    history: new DrawingHistory<readonly MindmapNode[]>(),
  })),
  withProps((store) => ({
    /**
     * The maps the user may see, by the whiteboard rule. Rules are not filters: a content manager lists the tenant,
     * everybody else sends one provable query per right (author, visibility), merged here.
     */
    mindmapsResource: rxResource({
      params: () => ({ currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        const user = params.currentUser;
        const queries = boardListQueries(store.appStore.tenantId(), user?.personKey, user?.roles, ['visibility']);
        const list$: Observable<MindmapModel[]> = queries.length === 0
          ? of([])
          : isBoardContentManager(user?.roles)
            ? store.firestoreService.searchData<MindmapModel>(MindmapCollection, queries[0], 'name', 'asc')
            : combineLatest(queries.map(q => store.firestoreService.searchData<MindmapModel>(MindmapCollection, q, 'none')))
                .pipe(map(lists => mergeBoards(lists)));
        return list$.pipe(debugListLoaded<MindmapModel>('MindmapStore.mindmaps', user));
      },
    }),
    /**
     * The open map as the database has it, live. Reloads for another user, not for every change of the user document: a
     * reload takes the map off the screen, with its zoom and an open name field.
     */
    mindmapResource: rxResource({
      params: resourceParams(() => ({ mindmapKey: store.mindmapKey(), userKey: store.appStore.currentUser()?.okey })),
      stream: ({ params }) => params.mindmapKey
        ? store.mindmapService.read(params.mindmapKey).pipe(debugItemLoaded('MindmapStore.mindmap', untracked(store.appStore.currentUser)))
        : of(undefined),
    }),
  })),

  withComputed((state) => ({
    currentUser: computed(() => state.appStore.currentUser()),
    tenantId: computed(() => state.appStore.tenantId()),
    mindmaps: computed(() => state.mindmapsResource.value() ?? []),
    mindmap: computed(() => state.mindmapResource.value()),
  })),

  withMethods((store) => ({
    /** The rule of the database: the author and content managers. */
    mayEdit(mindmap: MindmapModel | undefined): boolean {
      const user = store.currentUser();
      if (!mindmap || !user) return false;
      return isBoardContentManager(user.roles) || (!!user.personKey && mindmap.author?.key === user.personKey);
    },
  })),

  withComputed((store) => ({
    filteredMindmaps: computed(() => store.mindmaps().filter(mindmap => nameMatches(mindmap.index, store.searchTerm()))),
    canEdit: computed(() => store.mayEdit(store.mindmap())),
    canAdd: computed(() => !!store.currentUser()?.personKey),
  })),

  withProps(() => ({
    /**
     * What belongs to the open map alone. A new one per map: a save of the previous map that still waits for the network
     * must not keep the next map from showing.
     */
    session: {
      saver: new MindmapSaver(async () => true),
      /**
       * What a save writes. Kept apart from the signals: the resource is empty again while it reloads and when the page
       * closes, which is when the last change still has to be saved.
       */
      work: { map: undefined, nodes: [] } as MindmapWork,
      /** the last state of the database that was looked at, to tell a change from a repeated message */
      seen: '',
    },
  })),

  withMethods((store) => {
    const show = (nodes: readonly MindmapNode[], selectedKey: string): void => {
      patchState(store, {
        nodes, selectedKey: shownKey(nodes, selectedKey), canUndo: store.history.canUndo(), canRedo: store.history.canRedo(),
      });
    };

    /**
     * Takes over what the database has: on opening, and when somebody else changed the map. Never while an own change
     * is still on its way, the last save wins. The undo steps start over, they would take back the other person's work.
     */
    const adopt = (): void => {
      const mindmap = store.mindmap();
      if (!mindmap || mindmap.okey !== store.mindmapKey()) return;
      store.session.work.map = mindmap;
      if (store.session.saver.pending) return;
      const json = JSON.stringify(mindmap.nodes ?? []);
      if (json === store.session.seen) return;
      store.session.seen = json;
      const nodes = normalizeNodes(mindmap.nodes, mindmap.name);
      if (JSON.stringify(nodes) === JSON.stringify(store.nodes())) return; // the echo of an own save
      store.history.reset(nodes);
      show(nodes, store.selectedKey());
    };

    const save = async ({ map: mindmap, nodes }: MindmapWork): Promise<boolean> => {
      if (!mindmap || !store.mayEdit(mindmap)) return true; // signed out meanwhile: no right to save any more
      await store.mindmapService.saveNodes({ ...mindmap, nodes: [...nodes] });
      return true;
    };

    /** Shows an own change and saves it shortly after. */
    const edited = (nodes: readonly MindmapNode[], selectedKey: string): void => {
      show(nodes, selectedKey);
      store.session.work.nodes = nodes;
      store.session.saver.touch();
    };

    return {
      adopt,

      setMindmapKey(mindmapKey: string): void {
        if (mindmapKey === store.mindmapKey()) return;
        void store.session.saver.flush();
        const work: MindmapWork = { map: undefined, nodes: [] };
        store.session.work = work;
        store.session.saver = new MindmapSaver(() => save(work), SAVE_DELAY_MS, adopt, () => void store.alertService.showToast(store.i18n.save_error()));
        store.session.seen = '';
        store.history.reset();
        patchState(store, { mindmapKey, nodes: [], selectedKey: '', canUndo: false, canRedo: false });
      },

      /** Takes over a change of the map; false = refused, it could not be stored. */
      change(nodes: readonly MindmapNode[], selectedKey = store.selectedKey()): boolean {
        if (!store.canEdit()) return false;
        const fits = mindmapFits({ nodes: [...nodes] });
        // a map at its limit can still be cleared up
        if (fits !== 'ok' && nodes.length >= store.nodes().length) {
          void store.alertService.showToast(fits === 'tooMany' ? fill(store.i18n.tooMany(), { max: MINDMAP_MAX_NODES }) : store.i18n.tooBig());
          return false;
        }
        store.history.push(nodes);
        edited(nodes, selectedKey);
        return true;
      },

      undo(): void {
        const nodes = store.canEdit() ? store.history.undo() : undefined;
        if (!nodes) return;
        edited(nodes, store.selectedKey());
      },

      redo(): void {
        const nodes = store.canEdit() ? store.history.redo() : undefined;
        if (!nodes) return;
        edited(nodes, store.selectedKey());
      },

      /** Folds for the reader alone: nothing is saved. */
      toggleLocally(key: string): void {
        show(toggleCollapsed(store.nodes(), key), key);
      },
    };
  }),

  withMethods((store) => ({
    setSearchTerm(searchTerm: string): void {
      patchState(store, { searchTerm });
    },

    select(selectedKey: string): void {
      patchState(store, { selectedKey });
    },

    /** Saves what is waiting, at once. */
    async flush(): Promise<void> {
      await store.session.saver.flush();
    },

    /*-------------------------- topics --------------------------------*/

    /** Adds a topic below or beside the selected one. @returns its key, '' when it was refused */
    addNode(where: 'child' | 'sibling'): string {
      const selected = store.selectedKey();
      if (!selected) return '';
      const added: AddedNode = where === 'child' ? addChild(store.nodes(), selected) : addSibling(store.nodes(), selected);
      return store.change(added.nodes, added.key) ? added.key : '';
    },

    rename(key: string, name: string): void {
      const node = nodeByKey(store.nodes(), key);
      if (!node || node.name === name) return;
      store.change(patchNode(store.nodes(), key, { name }));
    },

    move(key: string, parentKey: string, index: number): void {
      const nodes = store.nodes();
      const isSamePlace = nodeByKey(nodes, key)?.parentKey === parentKey && childrenOf(nodes, parentKey)[index]?.key === key;
      if (!isSamePlace) store.change(moveNode(nodes, key, parentKey, index), key);
    },

    toggle(): void {
      const key = store.selectedKey();
      if (!nodeByKey(store.nodes(), key)?.parentKey || childrenOf(store.nodes(), key).length === 0) return;
      if (store.canEdit()) store.change(toggleCollapsed(store.nodes(), key));
      else store.toggleLocally(key);
    },

    /** Deletes a topic with its branch; asks first when there is a branch. The central topic stays. */
    async deleteTopic(key: string): Promise<void> {
      if (!nodeByKey(store.nodes(), key)?.parentKey) return;
      const count = descendantKeys(store.nodes(), key).size;
      if (count > 0 && !await store.alertService.confirm(fill(store.i18n.node_deleteConfirm(), { count }), true)) return;
      store.change(deleteNode(store.nodes(), key), selectionAfterDelete(store.nodes(), key));
    },
  })),

  withMethods((store) => ({
    /** The dialog of a topic: name, link, colour, note. */
    async editTopic(key: string): Promise<void> {
      const node = nodeByKey(store.nodes(), key);
      if (!node) return;
      const { MindmapNodeEditModal } = await import('./mindmap-node-edit.modal');
      const modal = await store.modalController.create({
        component: MindmapNodeEditModal,
        componentProps: { node: { ...node }, readOnly: !store.canEdit() },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss<MindmapNode>();
      if (role === 'delete') await store.deleteTopic(key);
      if (role !== 'confirm' || !data) return;
      // only what the dialog shows: the topic may have been moved or folded meanwhile
      const { name, url, color, note } = data;
      if (nodeByKey(store.nodes(), key)) store.change(patchNode(store.nodes(), key, { name, url, color, note }));
    },

    /*-------------------------- maps --------------------------------*/

    /** The details of a map. @returns the key of the saved map */
    async edit(mindmap: MindmapModel, readOnly: boolean): Promise<string | undefined> {
      const { MindmapEditModal } = await import('./mindmap-edit.modal');
      const currentUser = store.currentUser();
      const modal = await store.modalController.create({
        component: MindmapEditModal,
        componentProps: {
          mindmap, currentUser, tenantId: store.tenantId(), readOnly,
          // only roles the user holds, public ones only for content managers; the map keeps showing its own
          viewRoles: boardRoleOptions(store.appStore.getCategory('roles'), 'view', currentUser, mindmap.visibility),
        },
      });
      await modal.present();
      const { data, role } = await modal.onDidDismiss();
      if (role !== 'confirm' || readOnly || !isMindmap(data, store.tenantId())) return undefined;
      return data.okey.length === 0
        ? store.mindmapService.create(nameRoot(data), currentUser)
        : store.mindmapService.updateDetails(data, currentUser);
    },

    async delete(mindmap: MindmapModel): Promise<void> {
      if (!await store.alertService.confirm(store.i18n.delete_confirm(), true)) return;
      await store.mindmapService.delete(mindmap, store.currentUser());
    },

    /** Opens the map, so that its back button returns here. */
    async open(key: string): Promise<void> {
      const url = `/mindmap/${key}`;
      store.appNavigationService.resetLinkHistory(store.router.url);
      store.appNavigationService.pushLink(url);
      await navigateByUrl(store.router, url);
    },
  })),

  withMethods((store) => ({
    /** Asks for name and sharing of a new map, creates it and opens it. */
    async add(): Promise<void> {
      const mindmap = createMindmap(store.tenantId());
      const currentUser = store.currentUser();
      mindmap.author = currentUser ? getAvatarInfoForCurrentUser(currentUser) : undefined;
      const key = await store.edit(mindmap, false);
      if (key) await store.open(key);
    },
  })),

  withHooks({
    onInit(store) {
      effect(() => {
        store.mindmap();
        untracked(() => store.adopt());
      });
    },
    onDestroy(store) {
      void store.session.saver.flush();
    },
  }),
);
