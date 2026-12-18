import { computed, inject, Injectable } from '@angular/core';
import { AlertController, ModalController, ToastController } from '@ionic/angular';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import type { LinkCheckResult, WebsiteReviewRow } from '@okr/cms-website-render';
import { CreateWebsiteInput, WebsiteChecklistId, WebsiteService } from '@okr/cms-website-data-access';
import { WebsiteAddModal, WebsiteReviewEditModal } from '@okr/cms-website-ui';
import {
  filterReviewRows, REVIEW_CSV_COLUMNS, reviewEditPatch, reviewRowsToCsv, WEBSITE_I18N_KEYS, WEBSITE_REVIEW_I18N_KEYS,
  WebsiteAddFormModel, WebsiteI18n, WebsiteReviewEditFormModel, WebsiteReviewI18n,
} from '@okr/cms-website-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { fill, getFullName } from '@okr/shared-util-core';
import { confirm, downloadTextFile, showToast } from '@okr/shared-util-angular';

import { WebsiteLinksModal } from './website-links.modal';

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The callable's refusal: `code` ('functions/already-exists') and `message`. */
const errorOf = (e: unknown): { code: string; message: string } => ({
  code: String((e as { code?: unknown })?.code ?? ''),
  message: String((e as { message?: unknown })?.message ?? ''),
});

/**
 * The operator's website review (spec 1.223): every tenant website, read and changed only through the operator
 * callables (the app never reads another tenant's `websites` doc).
 */
export const _WebsiteReviewStore = signalStore(
  withState({
    rows: [] as WebsiteReviewRow[],
    loading: false,
    filter: '',
    showArchived: false,
    /** siteId whose links are being checked */
    checking: null as string | null,
    /** siteId being published, archived or unarchived */
    working: null as string | null,
  }),
  withProps(() => ({
    appStore: inject(AppStore),
    websiteService: inject(WebsiteService),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll(WEBSITE_REVIEW_I18N_KEYS) as WebsiteReviewI18n,
    /** publish problem texts, shared with the sitemap page */
    siteI18n: store.i18nService.translateAll(WEBSITE_I18N_KEYS) as WebsiteI18n,
  })),
  withComputed((store) => ({
    count: computed(() => store.rows().filter((r) => store.showArchived() || !r.isArchived).length),
    filteredRows: computed(() => filterReviewRows(store.rows(), store.filter(), store.showArchived())),
  })),
  withMethods((store) => {
    const toast = async (message: string): Promise<void> => showToast(store.toastController, message);
    const alert = async (header: string, message: string): Promise<void> => {
      const a = await store.alertController.create({ header, message, buttons: [store.i18n.review_ok()] });
      await a.present();
    };
    const problemText = (code: string): string => {
      const key = `problem_${code}` as keyof WebsiteI18n;
      return key in store.siteI18n ? store.siteI18n[key]() : code;
    };
    const problemLines = (problems: { code: string; detail?: string }[]): string =>
      problems.map((p) => escapeHtml(p.detail ? `${problemText(p.code)} (${p.detail})` : problemText(p.code))).join('<br>');
    const checklistText = (id: WebsiteChecklistId | string, params: Record<string, string>): string => {
      const key = `checklist_${id}` as keyof WebsiteReviewI18n;
      return key in store.i18n ? fill(store.i18n[key](), params) : id;
    };
    const rowOf = (siteId: string): WebsiteReviewRow | undefined => store.rows().find((r) => r.siteId === siteId);

    const load = async (): Promise<void> => {
      patchState(store, { loading: true });
      try {
        patchState(store, { rows: await store.websiteService.listReview() });
      } catch (e) {
        console.error('WebsiteReviewStore.load', e);
        await toast(store.i18n.review_load_failed());
      } finally {
        patchState(store, { loading: false });
      }
    };

    return {
      load,
      setFilter(filter: string): void { patchState(store, { filter }); },
      setShowArchived(showArchived: boolean): void { patchState(store, { showArchived }); },

      /** «nie», or the date (and the publisher's name when the operator knows the person) */
      publishedText(row: WebsiteReviewRow): string {
        // reading a label first makes a computed caller follow a language switch, as getActiveLang() is no signal
        const never = store.i18n.review_never();
        if (!row.lastPublishedAt) return never;
        const date = new Date(row.lastPublishedAt)
          .toLocaleString(store.i18nService.getActiveLang() || 'de', { dateStyle: 'medium', timeStyle: 'short' });
        const person = row.lastPublishedBy ? store.appStore.getPerson(row.lastPublishedBy) : undefined;
        return person ? `${date}, ${getFullName(person.firstName, person.lastName)}` : date;
      },

      /** Publishes a live site; problems are listed in an alert, success is toasted; then the rows are reloaded. */
      async publish(siteId: string): Promise<void> {
        const row = rowOf(siteId);
        if (!row || row.isArchived || !row.templateVersion || store.working()) return;
        patchState(store, { working: siteId });
        try {
          const result = await store.websiteService.publish(siteId);
          if (result.problems.length > 0) await alert(store.siteI18n.publish_problems_title(), problemLines(result.problems));
          else await toast(store.siteI18n.publish_done());
          await load();
        } catch (e) {
          console.error('WebsiteReviewStore.publish', e);
          const { message } = errorOf(e);
          const key = `problem_${message}` as keyof WebsiteI18n;
          await toast(message && key in store.siteI18n ? store.siteI18n[key]() : store.siteI18n.publish_failed());
        } finally {
          patchState(store, { working: null });
        }
      },

      /** Archive (banner + noindex) or unarchive (normal publish), after a confirmation. */
      async archive(siteId: string, archived: boolean): Promise<void> {
        if (store.working()) return;
        const i18n = store.i18n;
        const message = archived ? i18n.review_archive_confirm() : i18n.review_unarchive_confirm();
        if (!await confirm(store.alertController, message, i18n.review_ok(), i18n.review_cancel(), true)) return;
        patchState(store, { working: siteId });
        try {
          const result = await store.websiteService.setArchived(siteId, archived);
          if (result.problems.length > 0) await alert(store.siteI18n.publish_problems_title(), problemLines(result.problems));
          else await toast(archived ? i18n.review_archive_done() : i18n.review_unarchive_done());
        } catch (e) {
          console.error('WebsiteReviewStore.archive', e);
          await toast(i18n.review_archive_failed());
        } finally {
          patchState(store, { working: null });
        }
        await load();
      },

      /** Edits name, languages (add only) and taglines through `updateWebsiteOperator`. */
      async edit(row: WebsiteReviewRow): Promise<void> {
        const before: WebsiteReviewEditFormModel = {
          name: row.name, languages: [...(row.languages ?? [])], tagline: row.tagline ?? '', taglineI18n: { ...(row.taglineI18n ?? {}) },
        };
        const modal = await store.modalController.create({ component: WebsiteReviewEditModal, componentProps: { i18n: store.i18n, website: before } });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<WebsiteReviewEditFormModel>();
        if (role !== 'confirm' || !data) return;
        const patch = reviewEditPatch(before, data);
        if (Object.keys(patch).length === 0) return;
        try {
          await store.websiteService.updateOperator(row.siteId, patch);
          await toast(store.i18n.edit_saved());
          await load();
        } catch (e) {
          console.error('WebsiteReviewStore.edit', e);
          await toast(store.i18n.edit_failed());
        }
      },

      /** Creates the website doc and its Hosting site, then lists what is still to do. */
      async add(): Promise<void> {
        const modal = await store.modalController.create({ component: WebsiteAddModal, componentProps: { i18n: store.i18n } });
        await modal.present();
        const { data, role } = await modal.onDidDismiss<WebsiteAddFormModel>();
        if (role !== 'confirm' || !data) return;
        const input: CreateWebsiteInput = { tenantId: data.tenantId, siteId: data.siteId, name: data.name, languages: data.languages };
        if (data.domain) input.domain = data.domain;
        try {
          const result = await store.websiteService.createOperator(input);
          const params = { siteId: result.siteId, hostingSite: result.hostingSite };
          const steps = result.checklist.map((id, i) => `${i + 1}. ${escapeHtml(checklistText(id, params))}`).join('<br>');
          await alert(store.i18n.checklist_title(), `${escapeHtml(store.i18n.add_done())}<br><br>${steps}`);
          await load();
        } catch (e) {
          console.error('WebsiteReviewStore.add', e);
          const { code, message } = errorOf(e);
          // a doc with that siteId exists; another already-exists (a foreign Hosting site) carries its own text
          if (code.endsWith('already-exists') && /^website .* already exists$/.test(message)) await toast(store.i18n.add_exists());
          else await toast(message ? `${store.i18n.add_failed()} ${message}` : store.i18n.add_failed());
        }
      },

      /** Crawls one published site and shows its broken links. */
      async checkLinks(siteId: string): Promise<void> {
        if (store.checking()) return;
        patchState(store, { checking: siteId });
        await toast(store.i18n.links_running());
        try {
          const result: LinkCheckResult = await store.websiteService.checkLinks(siteId);
          const modal = await store.modalController.create({
            component: WebsiteLinksModal,
            componentProps: { i18n: store.i18n, result, siteName: rowOf(siteId)?.name ?? siteId },
          });
          await modal.present();
        } catch (e) {
          console.error('WebsiteReviewStore.checkLinks', e);
          await toast(store.i18n.links_failed());
        } finally {
          patchState(store, { checking: null });
        }
      },

      /** The visible rows as Excel-friendly CSV (UTF-8 with BOM, `;`). */
      async exportCsv(): Promise<void> {
        const i18n = store.i18n as unknown as Record<string, () => string>;
        const headers: Record<string, string> = {};
        for (const key of [...REVIEW_CSV_COLUMNS, 'yes', 'no', 'unknown']) headers[key] = i18n[`review_csv_${key}`]?.() ?? key;
        const csv = reviewRowsToCsv(store.filteredRows(), headers);
        await downloadTextFile(csv, `websites-${new Date().toISOString().slice(0, 10)}.csv`, { feature: 'cms', pii: false });
      },

      /** The browser's print dialog on the list's print stylesheet (save as PDF there). */
      print(): void {
        window.print();
      },
    };
  }),
);

@Injectable()
export class WebsiteReviewStore extends _WebsiteReviewStore {
  constructor() {
    super();
  }
}
