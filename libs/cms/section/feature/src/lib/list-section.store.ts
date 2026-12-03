import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AVATAR_INFO_SHAPE, AvatarInfo, ListConfig, ListItemModel, PersonModelName } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';
import { AlertService, resourceParams } from '@okr/shared-util-angular';

import { ListItemService } from '@okr/cms-section-data-access';
import { LIST_ITEM_NAME_LENGTH, SECTION_I18N_KEYS, canUseList, listItemValidations, nextListIndex, sortListItems } from '@okr/cms-section-util';

export type ListState = {
  /** the section's okey: the identity of the list */
  listKey: string;
  config: ListConfig;
  editMode: boolean;
};

const initialState: ListState = {
  listKey: '',
  config: { groupKey: '', showCompleted: true, allowClear: true },
  editMode: false,
};

/**
 * State of one List section (spec 1.195). The query is only issued when `canUseList` allows it:
 * the Firestore rules deny it otherwise, and a denied live query would surface as an error.
 */
export const ListStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    itemService: inject(ListItemService),
    alertService: inject(AlertService),
    i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS),
  })),
  withComputed((state) => ({
    personKey: computed(() => state.appStore.currentUser()?.personKey ?? ''),
    tenantId: computed(() => state.appStore.tenantId()),
    canUse: computed(() => canUseList(
      state.config(),
      state.appStore.getGroup(state.config().groupKey ?? ''),
      state.appStore.currentUser()?.personKey ?? '',
      hasRole('privileged', state.appStore.currentUser()),
    )),
  })),
  withProps((state) => ({
    itemsResource: rxResource({
      params: resourceParams(() => state.canUse() && state.listKey()
        ? { listKey: state.listKey(), groupKey: state.config().groupKey ?? '', tenantId: state.tenantId() }
        : undefined),
      stream: ({ params }) => params
        ? state.itemService.list(params.listKey, params.groupKey, params.tenantId)
        : of([] as ListItemModel[]),
    }),
  })),
  withComputed((state) => {
    const items = computed(() => state.itemsResource.value() ?? []);
    const sorted = computed(() => sortListItems(items()));
    return {
      items,
      open: computed(() => sorted().open),
      done: computed(() => state.config().showCompleted === false ? [] : sorted().done),
      doneCount: computed(() => sorted().done.length),
      total: computed(() => items().length),
      isLoading: computed(() => state.itemsResource.isLoading()),
      nameMaxLength: computed(() => LIST_ITEM_NAME_LENGTH),
    };
  }),
  withMethods((store) => {
    /** the caller as AvatarInfo (a copy: AVATAR_INFO_SHAPE is shared) */
    const me = (): AvatarInfo => {
      const person = store.appStore.currentPerson();
      return {
        ...AVATAR_INFO_SHAPE,
        key: store.personKey(),
        name1: person?.firstName ?? '',
        name2: person?.lastName ?? '',
        modelType: PersonModelName,
        type: person?.gender ?? '',
      };
    };
    const writable = () => !store.editMode() && store.canUse();
    /** Runs a write; a rejection (e.g. the entry was deleted meanwhile) becomes a friendly toast. */
    const attempt = async (write: () => Promise<void>): Promise<boolean> => {
      try {
        await write();
        return true;
      } catch (e) {
        console.warn('ListStore: write failed', e);
        await store.alertService.showToast(store.i18n.list_error());
        return false;
      }
    };
    const rename = async (item: ListItemModel, name: string): Promise<void> => {
      const text = name.trim();
      if (!writable() || text === '' || text === item.name || listItemValidations({ name: text }).hasErrors('name')) return;
      await attempt(() => store.itemService.rename(item, text));
    };

    return {
      setConfig(listKey: string, config: ListConfig, editMode: boolean): void {
        patchState(store, { listKey, config, editMode });
      },

      /** Vest errors of an entry text (keys for okr-error-note); [] when valid. */
      errorsOf(name: string): string[] {
        return listItemValidations(name === '' ? { name: '' } : { name }).getErrors('name');
      },

      async add(name: string): Promise<boolean> {
        const text = name.trim();
        if (!writable() || text === '' || listItemValidations({ name: text }).hasErrors('name')) return false;
        return attempt(() => store.itemService.add(store.listKey(), store.config().groupKey ?? '', text, nextListIndex(store.items()), me()));
      },

      async toggle(item: ListItemModel): Promise<void> {
        if (!writable()) return;
        await attempt(() => store.itemService.toggle(item, me()));
      },

      rename,

      async remove(item: ListItemModel): Promise<void> {
        if (!writable()) return;
        await attempt(() => store.itemService.remove(item));
      },

      /** Removes all ticked entries after a confirmation. */
      async clearCompleted(): Promise<void> {
        if (!writable() || !store.config().allowClear) return;
        const done = store.items().filter(i => !!i.completedAt);
        if (done.length === 0) return;
        if (!await store.alertService.confirm(store.i18n.list_clear_confirm(), true)) return;
        await attempt(() => store.itemService.clearCompleted(done));
      },

      /** Asks for a new text and renames. */
      async promptRename(item: ListItemModel): Promise<void> {
        if (!writable()) return;
        const text = await store.alertService.okrPrompt(store.i18n.list_rename(), store.i18n.list_rename_placeholder(), item.name);
        if (text !== undefined) await rename(item, text);
      },
    };
  }),
);
