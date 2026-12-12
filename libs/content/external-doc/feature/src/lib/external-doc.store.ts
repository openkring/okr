import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { AlertController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { ExternalDocService } from '@okr/content-external-doc-data-access';
import {
  activeConnectionOf, ConnectReturn, EXTDOC_FAILED_KEY, EXTERNAL_DOC_I18N_KEYS, ExternalDocI18n, externalDocErrorKey, externalDocState, ExternalDocState,
  pickerConfigOf,
} from '@okr/content-external-doc-util';
import { mayUploadIntoFolder } from '@okr/content-document-util';
import { FolderService } from '@okr/content-folder-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { ExternalDocModel, FolderModel, ProviderConnectionModel } from '@okr/shared-models';
import { AlertService, AppNavigationService, navigateByUrl, resourceParams } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';

import { GooglePickerError, GooglePickerService } from './google-picker.service';

const GRANT_INVALID_KEY = '@content.externalDoc.error.grantInvalid';
const RECONNECT_KEY = '@content.externalDoc.error.reconnect';

export type ExternalDocStoreState = {
  /** a callable is running: the page disables its buttons */
  busy: boolean;
  /** set by a successful connectFinish until the page has announced the connected account */
  justConnectedKey: string;
};

const initialState: ExternalDocStoreState = { busy: false, justConnectedKey: '' };

/**
 * Google-Dokumente (plan 1.7 Task 8): the member's Google connection and linked documents, read live from
 * Firestore (server-written), changed only through the `externalDoc` callable. Component-provided by
 * `ExternalDocList`; it opens no modal (folder choice is an alert), so there is no store ↔ modal cycle.
 */
export const ExternalDocStore = signalStore(
  withState(initialState),

  withProps(() => ({
    appStore: inject(AppStore),
    service: inject(ExternalDocService),
    picker: inject(GooglePickerService),
    folderService: inject(FolderService),
    i18nService: inject(I18nService),
    alertService: inject(AlertService),
    alertController: inject(AlertController),
    appNavigationService: inject(AppNavigationService),
    router: inject(Router),
  })),

  withProps((store) => ({
    i18n: store.i18nService.translateAll(EXTERNAL_DOC_I18N_KEYS) as ExternalDocI18n,
    connectionsResource: rxResource({
      params: resourceParams(() => ({ tenantId: store.appStore.tenantId(), uid: store.appStore.fbUser()?.uid ?? '' })),
      stream: ({ params }) => store.service.listConnections(params.tenantId, params.uid),
    }),
    docsResource: rxResource({
      params: resourceParams(() => ({ tenantId: store.appStore.tenantId(), personKey: store.appStore.currentUser()?.personKey ?? '' })),
      stream: ({ params }) => store.service.listDocs(params.tenantId, params.personKey),
    }),
    foldersResource: rxResource({
      params: resourceParams(() => ({ signedIn: !!store.appStore.currentUser() })),
      stream: ({ params }) => (params.signedIn ? store.folderService.list() : of([] as FolderModel[])),
    }),
  })),

  withComputed((store) => {
    const connections = computed(() => store.connectionsResource.value() ?? []);
    const folders = computed(() => store.foldersResource.value() ?? []);
    return {
      connections,
      /** the connection the page shows (active before expired, newest first); undefined = not connected */
      connection: computed(() => activeConnectionOf(connections())),
      docs: computed(() => [...(store.docsResource.value() ?? [])].sort((a, b) => a.title.localeCompare(b.title))),
      folderNames: computed(() => new Map(folders().map((f) => [f.okey, f.name]))),
      /** the folders the member may put files into: the server checks the same rule (mayLinkInto) */
      uploadFolders: computed(() => folders()
        .filter((f) => mayUploadIntoFolder(f, store.appStore.currentUser()))
        .sort((a, b) => a.name.localeCompare(b.name))),
      isLoading: computed(() => store.connectionsResource.isLoading() || store.docsResource.isLoading()),
    };
  }),

  withComputed((store) => ({
    connectionByKey: computed(() => new Map(store.connections().map((c) => [c.okey, c]))),
    justConnected: computed(() => store.connections().find((c) => c.okey === store.justConnectedKey())),
  })),

  withMethods((store) => {
    const toast = (key: string) => store.alertService.showToast(key);
    const fail = (err: unknown) => toast(externalDocErrorKey(err));
    const docOf = (key: string): ExternalDocModel | undefined => store.docs().find((d) => d.okey === key);

    /** Runs one callable with the busy flag; a failure shows the server's message. */
    async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
      patchState(store, { busy: true });
      try {
        return await fn();
      } catch (err) {
        await fail(err);
        return undefined;
      } finally {
        patchState(store, { busy: false });
      }
    }

    /** Asks for one of the folders the member may upload into. */
    async function selectFolder(): Promise<string | undefined> {
      const folders = store.uploadFolders();
      if (folders.length === 0) {
        await toast(store.i18n.folder_select_none());
        return undefined;
      }
      const alert = await store.alertController.create({
        header: store.i18n.folder_select_title(),
        inputs: folders.map((f, i) => ({ type: 'radio' as const, label: f.name, value: f.okey, checked: i === 0 })),
        buttons: [
          { text: store.i18n.cancel(), role: 'cancel' },
          { text: store.i18n.link(), role: 'confirm' },
        ],
      });
      await alert.present();
      const { data, role } = await alert.onDidDismiss<{ values?: string }>();
      return role === 'confirm' && typeof data?.values === 'string' ? data.values : undefined;
    }

    return {
      stateOf(doc: ExternalDocModel): ExternalDocState {
        return externalDocState(doc, store.connectionByKey().get(doc.connectionKey));
      },

      folderNameOf(folderKey: string): string {
        return store.folderNames().get(folderKey) ?? '';
      },

      /** Leaves the app for Google's consent page; the OAuth callback brings the browser back to this page. */
      async connect(): Promise<void> {
        const res = await run(() => store.service.connectStart(globalThis.location.origin));
        if (res?.url) globalThis.location.assign(res.url);
      },

      /** Handles the return from Google (the page has already cleared the url). */
      async handleConnectReturn(ret: ConnectReturn): Promise<void> {
        if (ret.kind === 'failed') {
          await toast(store.i18n.connect_failed());
          return;
        }
        if (ret.kind !== 'grant') return;
        patchState(store, { busy: true });
        try {
          const { connectionKey } = await store.service.connectFinish(ret.grant);
          patchState(store, { justConnectedKey: connectionKey });
        } catch (err) {
          const code = (err as { code?: unknown } | null)?.code;
          await toast(code === 'functions/permission-denied' || code === 'permission-denied' ? GRANT_INVALID_KEY : externalDocErrorKey(err));
        } finally {
          patchState(store, { busy: false });
        }
      },

      /** Announces the account just connected, once its connection document has arrived. */
      async announceConnected(conn: ProviderConnectionModel): Promise<void> {
        patchState(store, { justConnectedKey: '' });
        await toast(fill(store.i18n.connected_ok(), { email: conn.accountEmail }));
      },

      /** Picker → folder (asked unless given) → link. The first snapshot is imported by the server right away. */
      async linkFromPicker(folderKey?: string): Promise<void> {
        const conn = store.connection();
        if (!conn || conn.status !== 'active') {
          await toast(RECONNECT_KEY);
          return;
        }
        const config = pickerConfigOf(store.appStore.appConfig() as unknown as Record<string, unknown>, store.appStore.env.firebase);
        if (!config) {
          await toast(store.i18n.picker_unavailable());
          return;
        }
        const token = await run(() => store.service.pickerToken(conn.okey));
        if (!token) return;
        let picked: { fileId: string } | undefined;
        try {
          picked = await store.picker.pick(token.accessToken, config.apiKey, config.appId, store.i18nService.getActiveLang());
        } catch (err) {
          await toast(err instanceof GooglePickerError ? EXTDOC_FAILED_KEY : store.i18n.picker_unavailable());
          return;
        }
        if (!picked) return;
        const target = folderKey ?? (await selectFolder());
        if (!target) return;
        const fileId = picked.fileId;
        const res = await run(() => store.service.link(conn.okey, fileId, target));
        if (res) await toast(store.i18n.linked());
      },

      async importNow(key: string): Promise<void> {
        const res = await run(() => store.service.importNow(key));
        if (res) await toast(res.result !== 'unchanged' ? store.i18n.imported() : store.i18n.unchanged());
      },

      async setAutoImport(key: string, on: boolean): Promise<void> {
        await run(() => store.service.setAutoImport(key, on));
      },

      /** Stops watching and removes the link; the imported versions stay in the folder. */
      async unlink(key: string): Promise<void> {
        if (!(await store.alertService.confirm(store.i18n.unlink_confirm(), true))) return;
        await run(() => store.service.unlink(key));
      },

      /** Revokes okr's access at Google and deletes the stored token; the imported versions stay. */
      async disconnect(key: string): Promise<void> {
        if (!(await store.alertService.confirm(store.i18n.disconnect_confirm(), true))) return;
        await run(() => store.service.disconnect(key));
      },

      openInGoogle(key: string): void {
        const link = docOf(key)?.webViewLink;
        if (link?.startsWith('https://')) globalThis.open(link, '_blank', 'noopener');
      },

      /** The folder in the file browser, with back to this page. */
      async openFolder(key: string): Promise<void> {
        const folderKey = docOf(key)?.folderKey;
        if (!folderKey) return;
        const url = `/document/f:${encodeURIComponent(folderKey)}/c-documents`;
        // location.pathname, not router.url: the router may still hold the OAuth return's query and fragment
        store.appNavigationService.resetLinkHistory(globalThis.location.pathname);
        store.appNavigationService.pushLink(url);
        await navigateByUrl(store.router, url);
      },
    };
  }),
);
