// libs/content/pdf-template/feature/src/lib/template-edit.page.ts
import {
  ChangeDetectionStrategy, Component, computed, effect, inject,
  linkedSignal, OnDestroy, signal, untracked,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { rxResource } from '@angular/core/rxjs-interop';
import { DomSanitizer, SafeHtml, SafeResourceUrl } from '@angular/platform-browser';
import { of } from 'rxjs';
import {
  IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon,
  IonContent, IonSegment, IonSegmentButton, IonLabel, IonItem,
  IonInput, IonSelect, IonSelectOption, IonTextarea, IonSpinner,
  IonCheckbox, IonBackButton,
} from '@ionic/angular';

import { TemplateAddressWindow, TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ChangeConfirmation, ChangeConfirmationI18n } from '@okr/shared-ui';
import { downloadFromUrl } from '@okr/shared-util-angular';
import { fill, MAIL_LAYOUT_WIDTH, MAIL_WIDE_LAYOUT_WIDTH, mailLayoutWidth, safeStructuredClone, SYSTEM_TENANT, withFrameZoomGuard } from '@okr/shared-util-core';
import {
  checkTemplateFields, DRAFT_CONTENT, emailPublishProblem, footerChoices, forgottenHalf, hasTextHalf, HbsParse, insertAt, isSameDraft, isTemplateLoaded, newTemplateField, newTemplateVersion, passesFieldCheck, prettifyJson, previewPayload, renameInTexts,
  runPublish, starterEmailLayoutVersion, starterFooterVersion, storedPreviewVersion, TemplateFinding, withFieldOrder,
} from '@okr/content-pdf-template-util';
import { TemplateService } from '@okr/content-pdf-template-data-access';

import { TemplateFields } from './template-fields';
import { TemplateFindings } from './template-findings';
import { TemplateStore } from './template.store';

type EditorTab = 'metadata' | 'fields' | 'html' | 'css' | 'text' | 'preview';

@Component({
  selector: 'okr-template-edit-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [TemplateStore],
  imports: [
    SvgIconPipe, ChangeConfirmation, TemplateFields, TemplateFindings,
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon,
    IonContent, IonSegment, IonSegmentButton, IonLabel, IonItem,
    IonInput, IonSelect, IonSelectOption, IonTextarea, IonSpinner,
    IonCheckbox, IonBackButton,
  ],
  styles: [`
    .editor-area { width: 100%; font-family: monospace; font-size: 0.9rem; }
    .insert-field { flex: 0 0 auto; align-self: flex-start; }
    /* The HTML tab makes ion-content's scroll area a flex column so the editor
       grows to fill the remaining height (no magic offsets). The min-height is a
       fallback for the case ::part(scroll) is not honoured. */
    ion-content.fill-content::part(scroll) {
      display: flex;
      flex-direction: column;
    }
    /* plain textarea fills the available height (ion-textarea can't be stretched
       reliably because its native element lives in shadow DOM) */
    .code-editor {
      width: 100%;
      flex: 1 1 auto;
      min-height: calc(100dvh - 180px);
      box-sizing: border-box;
      padding: 12px;
      font-family: monospace;
      font-size: 0.9rem;
      line-height: 1.4;
      border: 1px solid var(--ion-color-step-250, #c8c8c8);
      border-radius: 6px;
      resize: none;
      background: var(--ion-background-color, #fff);
      color: var(--ion-text-color, #000);
    }
    .code-editor:focus { outline: none; border-color: var(--ion-color-primary); }
    .preview-frame { width: 100%; height: calc(100dvh - 180px); border: none; }
    .email-preview-subject { margin: 0 0 8px; font-weight: 600; }
    .email-preview-frame { width: 100%; height: 60dvh; border: 1px solid var(--ion-color-step-250, #c8c8c8); border-radius: 6px; background: #fff; }
    .email-preview-text {
      margin: 12px 0 0; padding: 12px; white-space: pre-wrap; word-break: break-word;
      font-family: monospace; font-size: 0.9rem;
      border: 1px solid var(--ion-color-step-250, #c8c8c8); border-radius: 6px;
    }
    .preview-placeholder { display: flex; align-items: center; justify-content: center; height: 300px; }
    ion-segment { margin: 8px; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start">
          <ion-back-button defaultHref="/templates" />
        </ion-buttons>
        <ion-title>
          {{ template()?.name || store.i18n.edit_fallback_name() }} · v{{ editorVersion().version }}
          {{ readOnly() ? store.i18n.edit_published() : store.i18n.edit_draft() }}
        </ion-title>
        @if(!readOnly() && hasSavedDraft()) {
          <ion-buttons slot="end">
            <ion-button fill="solid" color="primary" (click)="publish()" [disabled]="saving()">
              {{ store.i18n.edit_publish() }}
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>

      @if(showConfirmation()) {
        <okr-change-confirmation [i18n]="changeConfirmationI18n()"
          (saveClicked)="save()" (cancelClicked)="cancel()" />
      }

      <ion-segment [value]="activeTab()" (ionChange)="onTabChange($any($event.detail.value))">
        <ion-segment-button value="metadata"><ion-label>{{ store.i18n.tab_metadata() }}</ion-label></ion-segment-button>
        @if(hasFieldsTab()) {
          <ion-segment-button value="fields"><ion-label>{{ store.i18n.tab_fields() }}</ion-label></ion-segment-button>
        }
        <ion-segment-button value="html"><ion-label>{{ store.i18n.tab_html() }}</ion-label></ion-segment-button>
        @if(isTextTemplate()) {
          <ion-segment-button value="text"><ion-label>{{ store.i18n.tab_text() }}</ion-label></ion-segment-button>
        }
        <ion-segment-button value="preview"><ion-label>{{ store.i18n.tab_preview() }}</ion-label></ion-segment-button>
      </ion-segment>
    </ion-header>

    <ion-content class="ion-padding" [scrollY]="activeTab() !== 'fields'"
      [class.fill-content]="activeTab() === 'html' || activeTab() === 'text' || activeTab() === 'fields'">
      @if(activeTab() === 'metadata') {
        @if(template(); as tmpl) {
          <ion-item>
            <ion-label position="stacked">{{ store.i18n.name() }}</ion-label>
            <ion-input [value]="tmpl.name" (ionInput)="onTemplateFieldChange('name', $event.detail.value ?? '')" [disabled]="readOnly()" />
          </ion-item>
          <ion-item>
            <ion-label position="stacked">{{ store.i18n.description() }}</ion-label>
            <ion-input [value]="tmpl.description" (ionInput)="onTemplateFieldChange('description', $event.detail.value ?? '')" [disabled]="readOnly()" />
          </ion-item>
          @if(!isTextTemplate()) {
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.category() }}</ion-label>
              <ion-select [value]="tmpl.category" (ionChange)="onTemplateFieldChange('category', $event.detail.value)" [disabled]="readOnly()">
                <ion-select-option value="invoice">{{ store.i18n.cat_invoice() }}</ion-select-option>
                <ion-select-option value="expense">{{ store.i18n.cat_expense() }}</ion-select-option>
                <ion-select-option value="report">{{ store.i18n.cat_report() }}</ion-select-option>
                <ion-select-option value="dunning">{{ store.i18n.cat_dunning() }}</ion-select-option>
                <ion-select-option value="contract">{{ store.i18n.cat_contract() }}</ion-select-option>
                <ion-select-option value="confirmation">{{ store.i18n.cat_confirmation() }}</ion-select-option>
                <ion-select-option value="other">{{ store.i18n.cat_other() }}</ion-select-option>
              </ion-select>
            </ion-item>
          }
          @if(isContract()) {
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.contract_type() }}</ion-label>
              <ion-select [value]="tmpl.contractType" (ionChange)="onTemplateFieldChange('contractType', $event.detail.value)" [disabled]="readOnly()">
                <!-- tracked with the label: the select only repaints its text when an option is replaced -->
                @for(option of store.contractTypes(); track option.type + option.label) {
                  <ion-select-option [value]="option.type">{{ option.label }}</ion-select-option>
                }
              </ion-select>
            </ion-item>
          }
          @if(isEmailText()) {
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.subject_label() }}</ion-label>
              <ion-input [value]="editorVersion().subject" (ionInput)="onVersionChange('subject', $event.detail.value ?? '')" [disabled]="readOnly()" />
            </ion-item>
          }
          <ion-item>
            <ion-label position="stacked">{{ store.i18n.language() }}</ion-label>
            <ion-select [value]="tmpl.language" (ionChange)="onTemplateFieldChange('language', $event.detail.value)" [disabled]="readOnly()">
              <ion-select-option value="de">Deutsch</ion-select-option>
              <ion-select-option value="fr">Français</ion-select-option>
              <ion-select-option value="it">Italiano</ion-select-option>
              <ion-select-option value="en">English</ion-select-option>
            </ion-select>
          </ion-item>
          @if(!isTextTemplate()) {
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.output_format() }}</ion-label>
              <ion-select [value]="tmpl.defaultOutputFormat" (ionChange)="onTemplateFieldChange('defaultOutputFormat', $event.detail.value)" [disabled]="readOnly()">
                <ion-select-option value="pdf">PDF</ion-select-option>
                <ion-select-option value="docx">DOCX</ion-select-option>
                <ion-select-option value="html">HTML</ion-select-option>
              </ion-select>
            </ion-item>
          }
          @if(hasSampleData()) {
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.sample_data() }}</ion-label>
              <ion-textarea
                [value]="tmpl.sampleData"
                (ionInput)="onTemplateFieldChange('sampleData', $event.detail.value ?? '')"
                class="editor-area"
                [rows]="14"
                autoGrow="false"
                [disabled]="readOnly()"
                placeholder='{}'
              />
            </ion-item>
          }
          @if(isEmailLayout()) {
            <ion-item>
              <ion-checkbox
                [checked]="isWide()"
                (ionChange)="onTemplateFieldChange('mailWidth', $any($event).detail.checked ? wideWidth : normalWidth)"
                [disabled]="readOnly()">
                <span class="ion-text-wrap">{{ store.i18n.mail_wide() }}</span>
              </ion-checkbox>
            </ion-item>
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.mail_footer() }}</ion-label>
              <ion-select [value]="tmpl.footerKey ?? ''" (ionChange)="onTemplateFieldChange('footerKey', $event.detail.value)" [disabled]="readOnly()">
                <ion-select-option value="">{{ store.i18n.mail_footer_none() }}</ion-select-option>
                <!-- tracked with the name: the select only repaints its text when an option is replaced -->
                @for(footer of footers(); track footer.key + footer.name) {
                  <ion-select-option [value]="footer.key">{{ footer.name }}</ion-select-option>
                }
              </ion-select>
            </ion-item>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap"><p>{{ footerHint() }}</p></ion-label>
            </ion-item>
          }
          @if(!isTextTemplate()) {
            <ion-item>
              <ion-checkbox
                [checked]="tmpl.attachQrSlip"
                (ionChange)="onTemplateFieldChange('attachQrSlip', $any($event).detail.checked)"
                [disabled]="readOnly()">
                {{ store.i18n.qr_slip() }}
              </ion-checkbox>
            </ion-item>
            <ion-item>
              <ion-checkbox
                [checked]="tmpl.qrSlipWithAmount"
                (ionChange)="onTemplateFieldChange('qrSlipWithAmount', $any($event).detail.checked)"
                [disabled]="readOnly() || !tmpl.attachQrSlip">
                {{ store.i18n.qr_slip_amount() }}
              </ion-checkbox>
            </ion-item>
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.payee_org() }}</ion-label>
              <ion-input [value]="tmpl.payeeOrgId" (ionInput)="onTemplateFieldChange('payeeOrgId', $event.detail.value ?? '')" [disabled]="readOnly()" />
            </ion-item>
            <ion-item>
              <ion-label position="stacked">{{ store.i18n.address_window() }}</ion-label>
              <ion-select [value]="addressWindow()" (ionChange)="onTemplateFieldChange('addressWindow', $event.detail.value)" [disabled]="readOnly()">
                <ion-select-option value="none">{{ store.i18n.address_window_none() }}</ion-select-option>
                <ion-select-option value="left">{{ store.i18n.address_window_left() }}</ion-select-option>
                <ion-select-option value="right">{{ store.i18n.address_window_right() }}</ion-select-option>
              </ion-select>
            </ion-item>
          }
        }
      }

      @if(activeTab() === 'fields' || activeTab() === 'html') {
        <okr-template-findings [findings]="findings()" [fields]="fields()" [i18n]="store.i18n" [readOnly]="readOnly()"
          (createField)="createField($event)" />
      }

      @if(activeTab() === 'fields') {
        <okr-template-fields [fields]="fields()" [readOnly]="readOnly()"
          (fieldsChange)="onVersionChange('fields', $event)" (keyRenamed)="onKeyRenamed($event)" />
      }

      @if(activeTab() === 'html') {
        @if(!readOnly() && hasFieldsTab()) {
          <ion-button class="insert-field" fill="outline" size="small" (click)="insertField(htmlEditor)">
            <ion-icon src="{{ 'add' | svgIcon }}" slot="start" />
            {{ store.i18n.insert_field() }}
          </ion-button>
        }
        <textarea
          #htmlEditor
          class="code-editor"
          (blur)="onHtmlSelect(htmlEditor)"
          (select)="onHtmlSelect(htmlEditor)"
          [value]="editorVersion().html"
          (input)="onVersionChange('html', $any($event.target).value)"
          [readOnly]="readOnly()"
          spellcheck="false"
          [placeholder]="store.i18n.html_placeholder()"
        ></textarea>
      }

      @if(activeTab() === 'text') {
        <textarea
          class="code-editor"
          [value]="editorVersion().text ?? ''"
          (input)="onVersionChange('text', $any($event.target).value)"
          [readOnly]="readOnly()"
          spellcheck="false"
        ></textarea>
      }

      @if(activeTab() === 'preview') {
        @if(store.previewLoading() || isPreviewWaiting()) {
          <div class="preview-placeholder">
            <ion-spinner name="crescent" />
          </div>
        } @else if(isTextTemplate()) {
          @if(store.emailPreview(); as mail) {
            @if(mail.subject) {
              <p class="email-preview-subject">{{ store.i18n.subject_label() }}: {{ mail.subject }}</p>
            }
            <iframe class="email-preview-frame" [title]="store.i18n.tab_preview()" sandbox="" [srcdoc]="emailPreviewHtml()"></iframe>
            <pre class="email-preview-text">{{ mail.text }}</pre>
          } @else {
            <div class="preview-placeholder">
              <p>{{ footerFaultText() || store.i18n.preview_none() }}</p>
            </div>
          }
        } @else if(safePreviewUrl(); as url) {
          <div style="display: flex; justify-content: flex-end; gap: 8px; margin-bottom: 8px;">
            <ion-button fill="outline" size="small" (click)="store.sendPreview()">
              <ion-icon src="{{ 'send' | svgIcon }}" slot="start" />
              {{ store.i18n.preview_send() }}
            </ion-button>
            <ion-button fill="outline" size="small" (click)="downloadPreview()">
              <ion-icon src="{{ 'download' | svgIcon }}" slot="start" />
              {{ store.i18n.preview_download() }}
            </ion-button>
          </div>
          <iframe [src]="url" class="preview-frame" [title]="store.i18n.tab_preview()"></iframe>
        } @else {
          <div class="preview-placeholder">
            <p>{{ store.i18n.preview_none() }}</p>
          </div>
        }
      }
    </ion-content>
  `
})
export class TemplateEditPage implements OnDestroy {
  protected readonly store = inject(TemplateStore);
  private readonly templateService = inject(TemplateService);
  private readonly route = inject(ActivatedRoute);
  private readonly sanitizer = inject(DomSanitizer);

  private readonly templateKey = signal<string>('');
  protected readonly activeTab = signal<EditorTab>('metadata');
  protected readonly saving = signal(false);
  // read-only view of the current published version (?mode=view)
  protected readonly readOnly = signal(false);
  // provisional document created by 'add template' (?new=1) — discarded again when the
  // user leaves without ever saving
  private readonly isNew = signal(false);
  private savedOnce = false;
  /** the last or running write of the draft */
  private lastWrite: Promise<TemplateVersionModel | undefined> = Promise.resolve(undefined);
  // tracks unsaved edits; drives the change-confirmation banner (no save button)
  protected readonly dirty = signal(false);
  protected readonly showConfirmation = computed(() => this.dirty() && !this.readOnly());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.store.i18n.cancel(),
    save:   this.store.i18n.save(),
  } as ChangeConfirmationI18n));

  // Local mutable copy of the template for editing
  private readonly _localTemplate = signal<TemplateModel | undefined>(undefined);

  private readonly _templateResource = rxResource({
    params: this.templateKey,
    stream: ({ params: key }) =>
      key ? this.templateService.read(key) : of(undefined),
  });

  private readonly _versions = rxResource({
    params: this.templateKey,
    stream: ({ params: key }) =>
      key ? this.templateService.listVersions(key) : of([]),
  });

  private readonly isLoaded = computed(() => isTemplateLoaded(this._templateResource.value(), this._versions.value()));
  /** the preview was opened before the versions were here; it starts when they are */
  protected readonly isPreviewWaiting = signal(false);

  // Expose the local copy for the template; seed it from the resource when it loads
  protected readonly template = computed<TemplateModel | undefined>(() => {
    const local = this._localTemplate();
    if (local !== undefined) return local;
    return this._templateResource.value();
  });

  protected readonly draftVersion = linkedSignal<TemplateVersionModel>(() => this.deriveDraftVersion());

  /** Derive the editable draft version from the loaded template + versions. */
  private deriveDraftVersion(): TemplateVersionModel {
    const tmpl = this._templateResource.value();
    const versions = this._versions.value() ?? [];
    if (!tmpl) return newTemplateVersion(1);
    const draft = tmpl.draftVersion;
    if (draft) {
      return versions.find((v: TemplateVersionModel) => v.version === draft) ?? newTemplateVersion(draft);
    }
    // No active draft → start a new draft seeded from the current published version.
    // The next version number must not collide with any existing version (e.g. a
    // higher version kept after a rollback), so use max(existing, current) + 1.
    const maxVersion = versions.reduce(
      (max: number, v: TemplateVersionModel) => Math.max(max, v.version),
      tmpl.currentVersion ?? 0
    );
    // without any version yet: a layout starts from a frame that already holds the content slot, a footer from an example
    if (!tmpl.currentVersion && versions.length === 0) {
      if (tmpl.kind === 'emailLayout') return starterEmailLayoutVersion(maxVersion + 1);
      if (tmpl.kind === 'footer') return starterFooterVersion(maxVersion + 1);
    }
    const next = newTemplateVersion(maxVersion + 1);
    const current = versions.find((v: TemplateVersionModel) => v.version === tmpl.currentVersion);
    if (current) {
      next.html = current.html;
      next.css = current.css;
      next.text = current.text;
      next.subject = current.subject;
      next.partials = current.partials;
      next.assets = current.assets;
      if (current.fields) next.fields = [...current.fields];
    }
    return next;
  }

  // The version shown in the editor: the current published version in read-only
  // view mode, otherwise the editable draft.
  protected readonly editorVersion = computed<TemplateVersionModel>(() => {
    if (this.readOnly()) {
      const tmpl = this._templateResource.value();
      const versions = this._versions.value() ?? [];
      return versions.find((v: TemplateVersionModel) => v.version === tmpl?.currentVersion)
        ?? this.draftVersion();
    }
    return this.draftVersion();
  });

  // Publish is only possible once the draft being edited has actually been saved,
  // i.e. its version document exists in the (live) versions list.
  protected readonly hasSavedDraft = computed(() => {
    const versions = this._versions.value() ?? [];
    const draftNum = this.draftVersion().version;
    return versions.some((v: TemplateVersionModel) => v.version === draftNum);
  });

  // legacy templates (read raw from Firestore) lack the field
  protected readonly addressWindow = computed<TemplateAddressWindow>(() => this.template()?.addressWindow ?? 'none');

  /** True for email layouts, email texts and footers; false for a PDF template and while nothing is loaded. */
  protected readonly isTextTemplate = computed(() => {
    const tmpl = this.template();
    return tmpl !== undefined && hasTextHalf(tmpl);
  });
  /** Only a contract starts with form fields. Fields kept from before a change of category can still be edited. */
  protected readonly isContract = computed(() => !this.isTextTemplate() && this.template()?.category === 'contract');
  protected readonly fields = computed(() => this.editorVersion().fields ?? []);
  protected readonly hasFieldsTab = computed(() => this.isContract() || this.fields().length > 0);
  protected readonly findings = signal<TemplateFinding[]>([]);
  /** the last cursor position in the HTML; the end of the text until there is one */
  private htmlSelection = { start: Infinity, end: Infinity };
  private hbsParse?: Promise<HbsParse>;
  private readonly isFooter = computed(() => this.template()?.kind === 'footer');
  // only the mail texts have a subject; a layout wraps whatever mail it is given
  protected readonly isEmailText = computed(() => this.template()?.kind === 'emailText');
  protected readonly isEmailLayout = computed(() => this.template()?.kind === 'emailLayout');
  // legacy layouts lack `mailWidth`: they are the normal width
  protected readonly isWide = computed(() => mailLayoutWidth(this.template()?.mailWidth) === MAIL_WIDE_LAYOUT_WIDTH);
  protected readonly wideWidth = MAIL_WIDE_LAYOUT_WIDTH;
  protected readonly normalWidth = MAIL_LAYOUT_WIDTH;
  /** The footers a layout can choose, with a stored one that is no longer usable; a shared layout takes shared ones only. */
  protected readonly footers = computed(() => {
    const tmpl = this.template();
    if (!tmpl) return [];
    const owner = tmpl.tenants?.includes(SYSTEM_TENANT) ? SYSTEM_TENANT : this.store.appStore.tenantId();
    // while the list loads, nothing is known to be unavailable
    const unavailable = this.store.footersLoading() ? '' : this.store.i18n.mail_footer_unavailable();
    return footerChoices(this.store.footers(), owner, tmpl.footerKey, unavailable);
  });
  protected readonly footerHint = computed(() => fill(this.store.i18n.mail_footer_hint(), { slot: '{{{footer}}}' }));
  // a layout and a footer render the shared variables (and the content) only, so sample data would reach nothing
  protected readonly hasSampleData = computed(() => !this.isEmailLayout() && !this.isFooter());

  // the server-rendered mail goes into a sandboxed iframe (no scripts, no same-origin)
  protected readonly emailPreviewHtml = computed((): SafeHtml | string => {
    const mail = this.store.emailPreview();
    return mail ? this.sanitizer.bypassSecurityTrustHtml(withFrameZoomGuard(mail.html)) : '';
  });

  /** Why this footer has no preview; empty without a fault, and for a fault of another template. */
  protected readonly footerFaultText = computed(() => {
    const fault = this.store.footerFault();
    if (!fault || fault.templateKey !== this.templateKey()) return '';
    if (fault.reason) {
      return {
        'too-long':         this.store.i18n.preview_footer_too_long,
        'not-plain':        this.store.i18n.preview_footer_not_plain,
        'reserved-address': this.store.i18n.preview_footer_reserved_address,
        'misnested':        this.store.i18n.preview_footer_misnested,
      }[fault.reason]();
    }
    return fault.line === undefined
      ? this.store.i18n.preview_footer_fault()
      : fill(this.store.i18n.preview_footer_fault_line(), { n: fault.line });
  });

  protected readonly safePreviewUrl = computed((): SafeResourceUrl | null => {
    const url = this.store.previewUrl();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

  constructor() {
    effect(() => {
      const key = this.route.snapshot.paramMap.get('templateKey');
      if (key) this.templateKey.set(key);
      this.readOnly.set(this.route.snapshot.queryParamMap.get('mode') === 'view');
      this.isNew.set(this.route.snapshot.queryParamMap.get('new') === '1');
    }, { allowSignalWrites: true });

    effect(() => {
      if (this.isEmailLayout()) this.store.loadFooters();
    });

    effect(() => {
      if (!this.isPreviewWaiting() || !this.isLoaded()) return;
      untracked(() => {
        this.isPreviewWaiting.set(false);
        if (this.activeTab() === 'preview') void this.refreshPreview();
      });
    });

    // the last field of a version that is no contract is gone, and its tab with it
    effect(() => {
      if (this.activeTab() === 'fields' && !this.hasFieldsTab()) this.activeTab.set('html');
    });

    // compare text and fields, 300 ms after the last change of either
    effect((onCleanup) => {
      const version = this.editorVersion();
      if (!version.fields?.length) {
        this.findings.set([]);
        return;
      }
      const timer = setTimeout(() => void this.updateFindings(version), 300);
      onCleanup(() => clearTimeout(timer));
    });

    // Seed _localTemplate from resource once it loads
    effect(() => {
      const loaded = this._templateResource.value();
      if (loaded && this._localTemplate() === undefined) {
        const cloned = safeStructuredClone(loaded);
        if (cloned) {
          // show the sample data structured/indented for easier editing
          cloned.sampleData = prettifyJson(cloned.sampleData);
        }
        this._localTemplate.set(cloned ?? undefined);
      }
    }, { allowSignalWrites: true });
  }

  protected onTemplateFieldChange(field: keyof TemplateModel, value: unknown): void {
    const current = this.template();
    if (!current) return;
    const cloned = safeStructuredClone(current);
    if (!cloned) return;
    (cloned as unknown as Record<string, unknown>)[field as string] = value;
    this._localTemplate.set(cloned);
    this.dirty.set(true);
  }

  protected onVersionChange<K extends 'html' | 'css' | 'text' | 'subject' | 'partials' | 'fields'>(field: K, value: TemplateVersionModel[K]): void {
    const v = safeStructuredClone(this.draftVersion());
    if (!v) return;
    v[field] = value;
    this.draftVersion.set(v);
    this.dirty.set(true);
  }

  // ──────────────────────────────────────────
  // Form fields (spec 1.246)
  // ──────────────────────────────────────────

  /** The only place where Handlebars reaches the browser, and only to parse. A failed download is tried again. */
  private loadParse(): Promise<HbsParse> {
    this.hbsParse ??= import('handlebars').then((m) => m.default.parse).catch((ex) => {
      this.hbsParse = undefined;
      throw ex;
    });
    return this.hbsParse;
  }

  /** Checks a version. `undefined` when that is not possible, because Handlebars could not be loaded. */
  private async updateFindings(version: TemplateVersionModel): Promise<TemplateFinding[] | undefined> {
    try {
      const findings = checkTemplateFields(version, await this.loadParse());
      if (version === this.editorVersion()) this.findings.set(findings);   // else a newer check is on its way
      return findings;
    } catch (ex) {
      console.warn('TemplateEditPage.updateFindings: the text could not be checked', ex);
      return undefined;
    }
  }

  protected createField(key: string): void {
    this.onVersionChange('fields', withFieldOrder([...this.fields(), newTemplateField('text', this.fields(), { key, label: key })]));
  }

  /** Asks only when the text uses the old name. Without the parser the text stays, and the check shows the old name. */
  protected async onKeyRenamed({ from, to }: { from: string; to: string }): Promise<void> {
    const parse = await this.loadParse().catch(() => undefined);
    if (!parse || !renameInTexts(this.draftVersion(), from, to, parse)) return;
    if (!await this.store.confirmRenamePlaceholders(from, to)) return;
    const renamed = renameInTexts(this.draftVersion(), from, to, parse);
    if (!renamed) return;
    this.onVersionChange('html', renamed.html);
    this.onVersionChange('partials', renamed.partials);
  }

  protected onHtmlSelect(editor: HTMLTextAreaElement): void {
    this.htmlSelection = { start: editor.selectionStart, end: editor.selectionEnd };
  }

  /** Works on the text of the element: the browser may have changed the line breaks, which shifts the positions. */
  protected async insertField(editor: HTMLTextAreaElement): Promise<void> {
    const placeholder = await this.store.pickPlaceholder(this.fields());
    if (!placeholder) return;
    const { text, caret } = insertAt(editor.value, this.htmlSelection.start, this.htmlSelection.end, placeholder);
    this.onVersionChange('html', text);
    editor.value = text;
    editor.focus();
    editor.setSelectionRange(caret, caret);
    this.onHtmlSelect(editor);
  }

  /**
   * Persist the metadata + draft version (driven by the change-confirmation banner). While a save or a publish
   * runs nothing more is written: what is being checked and published must stay what is stored.
   * @return exactly the draft that was written; undefined when that failed: nothing else is touched and
   *   the edits stay dirty, so a preview must not go on with it.
   */
  protected async save(): Promise<TemplateVersionModel | undefined> {
    if (this.saving()) return this.lastWrite;
    this.saving.set(true);
    try {
      return await this.writeDraft();
    } finally {
      this.saving.set(false);
    }
  }

  private writeDraft(): Promise<TemplateVersionModel | undefined> {
    this.lastWrite = this.write(this.draftVersion());
    return this.lastWrite;
  }

  private async write(draft: TemplateVersionModel): Promise<TemplateVersionModel | undefined> {
    if (!await this.store.saveDraft(this.templateKey(), draft)) return undefined;
    const tmpl = this.template();
    let updated = tmpl;
    if (tmpl) {
      // Record the active draft on the template so re-editing reuses this version
      // instead of allocating a new number every save (which orphans drafts).
      // status/currentVersion belong to publish/discard/rollback, not to the editor: take
      // them from the live document. The local copy is seeded once, so after a publish it
      // still said draft/v0, and the next save reset the published template to unpublished.
      // updatedAt/updatedBy are written by publish too, and would go back to the older ones.
      const live = this._templateResource.value();
      updated = {
        ...tmpl,
        status: live?.status ?? tmpl.status,
        currentVersion: live?.currentVersion ?? tmpl.currentVersion,
        draftVersion: draft.version,
        updatedAt: live?.updatedAt ?? tmpl.updatedAt,
        updatedBy: live?.updatedBy ?? tmpl.updatedBy,
      };
      this._localTemplate.set(updated);
      await this.store.updateTemplate(updated);
    }
    // an edit made in the meantime is not stored yet
    if (this.template() === updated && isSameDraft(draft, this.draftVersion(), DRAFT_CONTENT)) this.dirty.set(false);
    this.savedOnce = true;
    return draft;
  }

  /**
   * A template added via 'add template' exists in Firestore before the editor opens (the
   * preview renderer and the version subcollection both need a key). If the user leaves
   * without ever saving, that document is debris — an unnamed v0 stub in the list — so it
   * is discarded here.
   *
   * The `savedOnce` flag only covers this instance; the state check is what makes a reload
   * (which keeps `new=1` in the URL but resets the flag) safe: anything that was saved has
   * a draft pointer and a version document, and is never touched.
   */
  public ngOnDestroy(): void {
    if (!this.isNew() || this.savedOnce) return;
    const tmpl = this._templateResource.value();
    const versions = this._versions.value() ?? [];
    if (!tmpl || tmpl.currentVersion > 0 || tmpl.draftVersion || versions.length > 0) return;
    void this.store.discardUnsavedTemplate(tmpl);
  }

  /** Discard unsaved edits and revert to the last loaded state. */
  protected cancel(): void {
    this._localTemplate.set(undefined);        // re-seeds from the resource via the effect
    this.draftVersion.set(this.deriveDraftVersion());
    this.dirty.set(false);
  }

  protected async publish(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);   // through the check and the dialogs, so that no second run and no other save starts
    try {
      const published = await runPublish<TemplateVersionModel>({
        save: () => this.writeDraft(),
        accept: (draft) => this.acceptDraft(draft),
        askChangelog: (draft) => this.store.askChangelog(draft.version),
        currentDraft: () => this.draftVersion(),
        showChanged: () => this.store.showPublishProblem('changed'),
        publish: (draft, changelog) => this.store.publishVersion(this.templateKey(), draft.version, changelog),
      });
      // Mirror publishVersion's pointer write into the local copy, so what the editor shows
      // (and would save) matches Firestore instead of the pre-publish snapshot.
      const tmpl = this._localTemplate();
      if (published && tmpl) {
        this._localTemplate.set({ ...tmpl, status: 'published', currentVersion: published.version, draftVersion: undefined });
      }
    } finally {
      this.saving.set(false);
    }
  }

  /** Whether the stored draft can be published; tells the user why not. */
  private async acceptDraft(draft: TemplateVersionModel): Promise<boolean> {
    const tmpl = this.template();
    const problem = tmpl && this.isTextTemplate() ? emailPublishProblem(tmpl, draft) : undefined;
    if (problem) {
      await this.store.showPublishProblem(problem);
      return false;
    }
    const isAccepted = await passesFieldCheck(draft, {
      findings: (version) => this.updateFindings(version),
      confirmWarnings: (findings) => this.store.confirmPublishWarnings(findings, draft.fields ?? []),
      showProblem: (reason) => {
        if (reason === 'findings') this.activeTab.set('html');   // the list is above the text
        return this.store.showPublishProblem(reason);
      },
    });
    // a faulty footer would be left out of every mail and page, so the server renders it first
    if (!isAccepted || (this.isFooter() && !await this.store.checkFooter(this.templateKey(), draft.version))) return false;
    if (!this.isTextTemplate()) return true;
    const currentNo = this._templateResource.value()?.currentVersion;
    const half = forgottenHalf(draft, this._versions.value()?.find((v: TemplateVersionModel) => v.version === currentNo));
    return !half || this.store.confirmForgottenHalf(half);
  }

  /** Switch tabs; generating the preview automatically when the preview tab opens. */
  protected onTabChange(tab: EditorTab): void {
    this.activeTab.set(tab);
    if (tab === 'preview') void this.refreshPreview();
  }

  protected async refreshPreview(): Promise<void> {
    if (!this.isLoaded()) {
      this.isPreviewWaiting.set(true);
      return;
    }
    // The renderer reads the version from Firestore, so edits must be persisted first.
    // save() also records draftVersion, so the version number stays stable (no
    // orphan/incrementing drafts). Without edits a stored version is shown and nothing
    // is written: a preview right after publishing must not start the next draft.
    const version = this.readOnly() ? this.editorVersion() : storedPreviewVersion(
      this._versions.value() ?? [], this.draftVersion().version, this._templateResource.value()?.currentVersion, this.dirty(),
    ) ?? await this.save();
    if (!version) return;
    if (this.isTextTemplate()) {
      await this.store.generateEmailPreview(this.templateKey(), version.version, this.isFooter());
      return;
    }
    await this.store.generatePreview(
      this.templateKey(),
      version,
      previewPayload(this.fields(), this.template()?.sampleData ?? '', this.template()?.language ?? 'de'),
      false,
      this.addressWindow(),
    );
  }

  protected async downloadPreview(): Promise<void> {
    const url = this.store.previewUrl();
    if (!url) return;
    if (!await downloadFromUrl(url, `preview-${this.templateKey()}.pdf`)) window.open(url, '_blank', 'noopener');
  }
}
