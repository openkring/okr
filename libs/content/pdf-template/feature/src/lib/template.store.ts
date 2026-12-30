// libs/content/pdf-template/feature/src/lib/template.store.ts
import { computed, inject, Signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { ActionSheetController, AlertController, ModalController, ToastController } from '@ionic/angular';
import { firstValueFrom } from 'rxjs';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';

import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { CONTRACT_TYPES, ContractType, Field, TemplateAddressWindow, TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import {
  DocEmailService, DocGenerationService, GenerateDocumentResponse, RenderedPreview, TemplateService,
} from '@okr/content-pdf-template-data-access';
import { EmailComposerModal } from '@okr/content-pdf-template-ui';
import {
  alertText, CONTRACT_TYPE_I18N_KEYS, emailCopyKey, emailPublishProblem, EmailPublishProblem, FieldCheckProblem, footerDeleteQuestion, footerFaultLine, FooterFaultReason, footerFaultReason, isTemplateFault, layoutsWithFooter, newEmailLayout, newEmailLayoutKey, newFooter, newFooterKey, newTemplate,
  newTemplateVersion, placeholderOptions, publishWarnings, TEMPLATE_I18N_KEYS, TemplateFinding, TemplateI18n, templateKindOf,
} from '@okr/content-pdf-template-util';
export type { TemplateI18n };

import { confirm, createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { nameMatches, SYSTEM_TENANT } from '@okr/shared-util-core';

/** Which kind of template the list shows: PDF documents, email layouts and texts, or footers. */
export type TemplateListKind = 'pdf' | 'email' | 'footer';

/** Why a template cannot be published; `changed` is an edit made while it was being published. */
export type TemplatePublishProblem = EmailPublishProblem | FieldCheckProblem | 'changed';

interface TemplateState {
  searchTerm: string;
  listKind: TemplateListKind;
  /** Set by the editor of an email layout, which offers the footers without the footer list showing. */
  footersWanted: boolean;
  previewUrl: string;
  previewStoragePath: string;
  previewFilename: string;
  previewLoading: boolean;
  /** The email template as the server renders it; undefined until a preview ran. */
  emailPreview: RenderedPreview | undefined;
  /** Why the server could not render a footer, shown in place of its preview. */
  footerFault: { templateKey: string; reason: FooterFaultReason | undefined; line: number | undefined } | undefined;
}

const initialState: TemplateState = {
  searchTerm: '',
  listKind: 'pdf',
  footersWanted: false,
  previewUrl: '',
  previewStoragePath: '',
  previewFilename: '',
  previewLoading: false,
  emailPreview: undefined,
  footerFault: undefined,
};

export const TemplateStore = signalStore(
  withState(initialState),
  withProps(() => ({
    i18n:     inject(I18nService).translateAll(TEMPLATE_I18N_KEYS) as TemplateI18n,
    contractTypeI18n: inject(I18nService).translateAll(CONTRACT_TYPE_I18N_KEYS) as Record<ContractType, Signal<string>>,
    templateService: inject(TemplateService),
    docGenService:   inject(DocGenerationService),
    docEmailService: inject(DocEmailService),
    appStore:        inject(AppStore),
    modalController: inject(ModalController),
    alertController: inject(AlertController),
    toastController: inject(ToastController),
    actionSheetController: inject(ActionSheetController),
  })),
  withProps(store => ({
    allTemplatesResource: rxResource({
      params: () => ({ 
        tenantId: store.appStore.tenantId() 
      }),
      stream: () => store.templateService.list(),
    }),
    // loaded only while the email segment is showing; an undefined param keeps the resource idle
    emailTemplatesResource: rxResource({
      params: () => store.listKind() === 'email' ? { tenantId: store.appStore.tenantId() } : undefined,
      stream: () => store.templateService.listEmailTemplates(),
    }),
    footersResource: rxResource({
      params: () => store.listKind() === 'footer' || store.footersWanted() ? { tenantId: store.appStore.tenantId() } : undefined,
      stream: () => store.templateService.listFooters(),
    }),
  })),
  withComputed(store => ({
    isLoading: computed(() => ({
      pdf:    store.allTemplatesResource,
      email:  store.emailTemplatesResource,
      footer: store.footersResource,
    })[store.listKind()].isLoading()),
    templates:  computed(() => (store.allTemplatesResource.value() ?? []) as TemplateModel[]),
    currentUser: computed(() => store.appStore.currentUser()),
    contractTypes: computed(() => CONTRACT_TYPES.map(type => ({ type, label: store.contractTypeI18n[type]() }))),
    footers: computed(() => (store.footersResource.value() ?? []) as TemplateModel[]),
    footersLoading: computed(() => store.footersResource.isLoading()),
    /**
     * The email templates of this tenant. A shared doc is left out when the tenant's copy of it
     * is in the list, so a tenant sees its own copy only. An archived copy is not in the list,
     * so the shared doc shows again.
     */
    emailTemplates: computed(() => {
      const all = (store.emailTemplatesResource.value() ?? []) as TemplateModel[];
      const tenantId = store.appStore.tenantId();
      const keys = new Set(all.map(t => t.okey));
      return all.filter(t => !(t.tenants ?? []).includes(SYSTEM_TENANT) || !keys.has(emailCopyKey(t.okey, tenantId)));
    }),
  })),
  withComputed(store => ({
    filteredTemplates: computed(() => {
      const searchTerm = store.searchTerm();
      const kind = store.listKind();
      let templates = (
        kind === 'email' ? store.emailTemplates()
          : (kind === 'footer' ? store.footersResource.value() : store.allTemplatesResource.value()) ?? []
      ) as TemplateModel[];
      // filter by search term
      if (searchTerm) {
        templates = templates.filter(i => nameMatches(i.index, searchTerm));
      }
      return templates;
    }),
  })),
  withMethods(store => {
  // newest email preview request; an older call that resolves later must not overwrite it
  let emailPreviewSeq = 0;
  return {
    setSearchTerm(term: string): void {
      patchState(store, { searchTerm: term });
    },

    setListKind(kind: TemplateListKind): void {
      patchState(store, { listKind: kind });
    },

    loadFooters(): void {
      patchState(store, { footersWanted: true });
    },

    /**
     * Create the provisional document behind 'add template'. Silent: it is only a
     * template once the user saves it in the editor — until then leaving the editor
     * discards it again (see discardUnsavedTemplate).
     */
    async createTemplate(): Promise<string | undefined> {
      const tmpl = newTemplate(store.appStore.tenantId());
      return store.templateService.create(tmpl, store.currentUser(), true);
    },

    /**
     * Create the provisional document behind 'add template' on the email tab: a new layout of this
     * tenant (spec 1.145 offers every published layout as a Vorlage). A new email text is not offered:
     * the server only reads texts under fixed ids, so a text with a free id would never be sent.
     */
    async createEmailLayout(): Promise<string | undefined> {
      const tenantId = store.appStore.tenantId();
      return store.templateService.create(newEmailLayout(tenantId, newEmailLayoutKey(tenantId)), store.currentUser(), true);
    },

    /** Create the provisional document behind 'add template' on the footer tab. */
    async createFooter(): Promise<string | undefined> {
      const tenantId = store.appStore.tenantId();
      const footer = newFooter(tenantId, newFooterKey(tenantId), store.i18n.kind_footer());
      return store.templateService.create(footer, store.currentUser(), true);
    },

    /** Discard a provisional template the user left without saving. */
    async discardUnsavedTemplate(template: TemplateModel): Promise<void> {
      await store.templateService.discardUnsaved(template, store.currentUser());
    },

    /**
     * Copy a template (settings + content of its effective version) into a new
     * unpublished draft template.
     * @return the key of the new template, or undefined if the copy failed
     */
    async copyTemplate(template: TemplateModel): Promise<string | undefined> {
      const key = await store.templateService.copy(
        template, store.i18n.copy_suffix(), store.currentUser()
      );
      const toast = await store.toastController.create({
        message:  key ? store.i18n.copy_conf() : store.i18n.copy_error(),
        duration: key ? 2000 : 3000,
        color:    key ? 'success' : 'danger',
      });
      await toast.present();
      return key;
    },

    /**
     * Copy a shared email template into the tenant's own copy, or open the copy it already has.
     * @return the key of the tenant's copy, or undefined if the copy failed
     */
    async copyEmailTemplate(template: TemplateModel): Promise<string | undefined> {
      const key = await store.templateService.copyEmailTemplate(template, store.currentUser());
      const toast = await store.toastController.create({
        message:  key ? store.i18n.copy_conf() : store.i18n.copy_error(),
        duration: key ? 2000 : 3000,
        color:    key ? 'success' : 'danger',
      });
      await toast.present();
      return key;
    },

    async updateTemplate(template: TemplateModel): Promise<void> {
      await store.templateService.update(template, store.currentUser());
    },

    async deleteTemplate(template: TemplateModel): Promise<void> {
      // a footer can be in use elsewhere, so deleting it is confirmed first
      if (templateKindOf(template) === 'footer') {
        const layouts = layoutsWithFooter(await firstValueFrom(store.templateService.listEmailTemplates()), template.okey);
        const question = footerDeleteQuestion(layouts, store.i18n.delete_confirm_footer_layouts(), store.i18n.delete_confirm_footer());
        if (!await confirm(store.alertController, question, store.i18n.ok(), store.i18n.cancel(), true)) return;
      }
      await store.templateService.delete(template, store.currentUser());
    },

    /**
     * Revert to the last version:
     * - if a draft exists, discard the draft (back to the current published version);
     * - otherwise roll the published pointer back to the nearest published version; without one nothing changes.
     */
    async revertToLastVersion(template: TemplateModel): Promise<void> {
      try {
        if (template.draftVersion) {
          await store.templateService.discardDraft(template, store.currentUser());
        } else if (!await store.templateService.rollbackVersion(template, store.currentUser())) {
          return;
        }
        const toast = await store.toastController.create({
          message:  store.i18n.revert_conf(),
          duration: 2000,
          color:    'success',
        });
        await toast.present();
      } catch {
        const toast = await store.toastController.create({
          message:  store.i18n.revert_error(),
          duration: 3000,
          color:    'danger',
        });
        await toast.present();
      }
    },

    /** @return true when the draft version was written; false after the error toast. */
    async saveDraft(templateKey: string, version: TemplateVersionModel): Promise<boolean> {
      try {
        // On a failed write the service has shown its own error toast and returns no key.
        const saved = await store.templateService.saveDraftVersion(templateKey, version, store.currentUser());
        if (!saved) return false;
        const toast = await store.toastController.create({
          message:  store.i18n.save_draft_conf(),
          duration: 2000,
          color:    'success',
        });
        await toast.present();
        return true;
      } catch {
        const toast = await store.toastController.create({
          message:  store.i18n.save_draft_error(),
          duration: 3000,
          color:    'danger',
        });
        await toast.present();
        return false;
      }
    },

    /** Asks for the note on the changes; `undefined` when cancelled. */
    async askChangelog(versionNum: number): Promise<string | undefined> {
      // Lazy import: keeps the modal out of the store's static import graph
      const { TemplatePublishModal } = await import('@okr/content-pdf-template-ui');
      const modal = await store.modalController.create({
        component: TemplatePublishModal,
        componentProps: { versionNum },
      });
      await modal.present();
      const { data, role } = await modal.onWillDismiss<{ changelog: string }>();
      return role === 'confirm' ? data?.changelog || undefined : undefined;
    },

    async publishVersion(templateKey: string, versionNum: number, changelog: string): Promise<boolean> {
      try {
        await store.templateService.publishVersion(
          templateKey, versionNum, changelog, store.currentUser()
        );
        const toast = await store.toastController.create({
          message:  store.i18n.publish_conf(),
          duration: 2000,
          color:    'success',
        });
        await toast.present();
        return true;
      } catch {
        const toast = await store.toastController.create({
          message:  store.i18n.publish_error(),
          duration: 3000,
          color:    'danger',
        });
        await toast.present();
        return false;
      }
    },

    /** Open the email composer for the current preview document (attached via its storage path). */
    async sendPreview(): Promise<void> {
      const storagePath = store.previewStoragePath();
      if (!storagePath) return;
      const modal = await store.modalController.create({
        component: EmailComposerModal,
        componentProps: {
          storagePath,
          filename: store.previewFilename() || 'document.pdf',
          outputFormat: 'pdf',
        },
        cssClass: 'modal-wide',
      });
      await modal.present();
    },

    /**
     * Render a saved version of an email template on the server (same renderer as the real mail).
     * The server error is technical English, so the user gets the plain preview label and the
     * detail goes to the console.
     */
    async generateEmailPreview(templateKey: string, version: number, isFooter = false): Promise<RenderedPreview | undefined> {
      const id = ++emailPreviewSeq;
      patchState(store, { previewLoading: true, emailPreview: undefined, footerFault: undefined });
      try {
        const rendered = await store.docEmailService.renderTemplatePreview(templateKey, version);
        if (id !== emailPreviewSeq) return undefined;
        patchState(store, { emailPreview: rendered });
        return rendered;
      } catch (err) {
        if (id !== emailPreviewSeq) return undefined;
        console.error('TemplateStore.generateEmailPreview: renderEmailPreview failed', err);
        if (isFooter && isTemplateFault(err)) patchState(store, { footerFault: { templateKey, reason: footerFaultReason(err), line: footerFaultLine(err) } });
        const toast = await store.toastController.create({
          message:  store.i18n.preview_error(),
          duration: 4000,
          color:    'danger',
        });
        await toast.present();
        return undefined;
      } finally {
        if (id === emailPreviewSeq) patchState(store, { previewLoading: false });
      }
    },

    /**
     * Render a saved footer version before it is published. Only `failed-precondition` means the footer is
     * at fault; a config or database failure (`internal`) and a lost connection get the plain preview message.
     * @return true when the footer renders; false after the error toast
     */
    async checkFooter(templateKey: string, version: number): Promise<boolean> {
      try {
        await store.docEmailService.renderTemplatePreview(templateKey, version);
        return true;
      } catch (err) {
        console.error('TemplateStore.checkFooter: renderEmailPreview failed', err);
        const toast = await store.toastController.create({
          message:  isTemplateFault(err) ? store.i18n.publish_footer_error() : store.i18n.preview_error(),
          duration: 4000,
          color:    'danger',
        });
        await toast.present();
        return false;
      }
    },

    /** Tell the user why an email template or footer cannot be published (nothing is published). */
    async showPublishProblem(problem: TemplatePublishProblem): Promise<void> {
      const message = {
        no_content: store.i18n.publish_no_content,
        no_link:    store.i18n.publish_no_link,
        no_subject: store.i18n.publish_no_subject,
        no_footer_content: store.i18n.publish_no_footer_content,
        no_footer_html: store.i18n.publish_no_footer_html,
        no_footer_text: store.i18n.publish_no_footer_text,
        no_footer_chosen: store.i18n.publish_no_footer_chosen,
        findings:   store.i18n.publish_findings,
        unchecked:  store.i18n.publish_unchecked,
        changed:    store.i18n.publish_changed,
      }[problem]();
      const toast = await store.toastController.create({ message, duration: 4000, color: 'danger' });
      await toast.present();
    },

    /** Asks once about everything that does not block publishing; true without such findings. */
    async confirmPublishWarnings(findings: TemplateFinding[], fields: Field[]): Promise<boolean> {
      const warnings = publishWarnings(findings, fields, {
        unused: store.i18n.publish_unused(),
        noSignatures: store.i18n.finding_no_signatures(),
      });
      if (!warnings) return true;
      return confirm(store.alertController, `${warnings} ${store.i18n.publish_anyway()}`, store.i18n.edit_publish(), store.i18n.cancel(), true);
    },

    /** Asks whether to publish although this half of the email template is still as published. */
    async confirmForgottenHalf(half: 'html' | 'text'): Promise<boolean> {
      const warning = half === 'html' ? store.i18n.publish_same_html() : store.i18n.publish_same_text();
      return confirm(store.alertController, `${warning} ${store.i18n.publish_anyway()}`, store.i18n.edit_publish(), store.i18n.cancel(), true);
    },

    async confirmRenamePlaceholders(from: string, to: string): Promise<boolean> {
      return confirm(store.alertController, alertText(store.i18n.rename_placeholders(), { from, to }), store.i18n.ok(), store.i18n.cancel(), true);
    },

    /** Offers the fields and the standard values; returns the text to insert, undefined when cancelled. */
    async pickPlaceholder(fields: Field[]): Promise<string | undefined> {
      const options = placeholderOptions(fields);
      const imgixBaseUrl = store.appStore.env.services.imgixBaseUrl;
      const sheetOptions = createActionSheetOptions(store.i18n.insert_field());
      sheetOptions.buttons = [
        ...options.map(({ label, text }, i) =>
          createActionSheetButton(String(i), label ? `${label}: ${text}` : text, imgixBaseUrl)),
        createActionSheetButton('cancel', store.i18n.cancel(), imgixBaseUrl, 'cancel'),
      ];
      const sheet = await store.actionSheetController.create(sheetOptions);
      await sheet.present();
      const { data } = await sheet.onDidDismiss();
      return options[Number(data?.action)]?.text;
    },

    async generatePreview(
      templateKey: string,
      version: TemplateVersionModel,
      payload: Record<string, unknown>,
      persist = true,
      addressWindow: TemplateAddressWindow = 'none'
    ): Promise<GenerateDocumentResponse | undefined> {
      patchState(store, { previewLoading: true, previewUrl: '', previewStoragePath: '', previewFilename: '' });
      try {
        // In read-only view the version already exists in Firestore, so don't write a draft.
        if (persist) {
          await store.templateService.saveDraftVersion(templateKey, version, store.currentUser());
        }
        const response = await store.docGenService.preview(
          templateKey, payload, version.version, addressWindow === 'none' ? undefined : addressWindow
        );
        patchState(store, {
          previewUrl: response.url,
          previewStoragePath: response.storagePath,
          previewFilename: response.filename,
        });
        return response;
      } catch (err) {
        const toast = await store.toastController.create({
          message:  `${store.i18n.preview_error()}: ${String(err)}`,
          duration: 4000,
          color:    'danger',
        });
        await toast.present();
        return undefined;
      } finally {
        patchState(store, { previewLoading: false });
      }
    },
  };
  })
);
