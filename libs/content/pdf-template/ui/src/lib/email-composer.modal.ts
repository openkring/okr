// libs/content/pdf-template/ui/src/lib/email-composer.modal.ts
import {
  ChangeDetectionStrategy, Component, ComponentRef, computed, DestroyRef, effect, inject, input, linkedSignal, PLATFORM_ID, signal, TemplateRef, Type,
  untracked, viewChild, ViewContainerRef,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { form } from '@angular/forms/signals';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { filter, firstValueFrom, tap } from 'rxjs';
import {
  IonButton, IonContent,
  IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonIcon, IonChip, IonLabel, IonNote,
  IonSegment, IonSegmentButton, IonItem, IonAccordionGroup, IonAccordion, IonPopover, IonSpinner,
  AlertController, IonModalToken, ModalController, ToastController,
} from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import {
  ChangeConfirmation, ChangeConfirmationI18n, Checkbox, CheckboxI18n,
  EmailInput, EmailInputI18n, ErrorNote, Header, Spinner, TextareaInputI18n, TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { RichTextInput } from '@okr/shared-ui-editor';
import { DEFAULT_POST_OPTIONS, DeliveryChannel, EmailLayoutChoice, LAYOUT_CHOICES, PostOptions } from '@okr/shared-models';
import { fill, hasRole, householdRecipientKey, MailingHousehold, mailRegistrationKeys, needsEmailNormalization, withFrameZoomGuard } from '@okr/shared-util-core';
import { dismissOverlay, isBrowser, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { FILE_SOURCE_PICKER } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import {
  ACTIVE_MAILING_CHANNELS, applyHouseholds, buildVersandRows, EMAIL_ONLY_MAILING_CHANNELS, emailBodyHasContent, emailLayoutOptions, emailOnlyDeliveries,
  personalMailGreeting, GROUP_ADMIN_MAILING_CHANNELS, groupReachWarnings, hasPostDelivery, isSenderDomainAllowed,
  nonPdfAttachmentNames, parseEmails, sharedEmailCount, untickEmailAddress, withLinksInNewTab, toggleDelivery, versandBcc, versandDeliveries,
  EmailComposerFormModel, emailComposerValidations, VersandDeliveries, VersandEvent, VersandRow,
  EMAIL_COMPOSER_I18N_KEYS, EMAIL_COMPOSER_MSG_KEYS, EmailComposerI18n, isLetterPictureRefusal, mailEditorWanted, MailPageMeta, mailPageRefusalBlockId,
  layoutMailWidthOf, mailPageRefusalKey, MAIL_LAYOUT_SLOT_BODY, PREVIEW_MOBILE_WIDTH, testMailRefusalKey, withLayoutSlot, type PreviewWidth,
  choicesWithoutSubject, composerCloseDecision, draftCandidates, START_LOAD_MS, startChoices, startStepWanted,
  type MailingView, type StartChoice, type StartPage, type StartPick,
} from '@okr/content-pdf-template-util';
import {
  ARTICLE_BLOCKS_MAX, firstTextId, mailArticle, mailBlocksFirstWords, mailBlocksFromBody, mailBlocksHaveContent, type MailEditorContext,
} from '@okr/cms-section-util';
import {
  DocEmailService, InlineAttachment, MailingLetters, MailingService, PostQuote, SendMailingRequest, TemplateService,
} from '@okr/content-pdf-template-data-access';
import type { MailBlock } from '@okr/shared-models';

import { EmailLayoutPicker } from './email-layout-picker';
import { VersandAddressList } from './versand-address-list';
import { VersandDeliveryTable } from './versand-delivery-table';
import { PostMode, PostversandStep } from './postversand-step';
import { VersandInfoModal } from './versand-info.modal';
import { APP_STORE_MIN } from '@okr/shared-data-access';
import { MailPageService } from '@okr/content-pdf-template-data-access';
import { MailPageDraft } from './mail-page-draft';
import { MailStartModal } from './mail-start.modal';
import { MailLayoutFrame } from './mail-layout-frame';

/** What the close question answered: keep the draft, throw it away, or stay. */
type CloseAnswer = 'keep' | 'discard' | 'back';

/** Debounce of the price request while the sender changes options or the draft. */
const QUOTE_DEBOUNCE_MS = 400;

/** The message and code a callable error carries: Firebase prefixes the code with `functions/`. */
function callableError(err: unknown): { code: string; message: string } {
  const e = err as { code?: unknown; message?: unknown } | undefined;
  const code = typeof e?.code === 'string' ? e.code.replace(/^functions\//, '') : '';
  return { code, message: typeof e?.message === 'string' ? e.message : String(err) };
}

/** Above this many recipients the sender confirms the counts before anything goes out. */
const CONFIRM_ABOVE = 10;

/** Reject files larger than this client-side (the CF caps inline attachments at 8 MB). */
const MAX_ATTACHMENT_BYTES = 7 * 1024 * 1024;

/**
 * A composed mail as handed to a caller-supplied send handler: recipients, sender, subject, the message
 * body with the layout it is wrapped in (the server does the wrapping), the name of the document the
 * mail announces as attached, and the files added in the composer. The caller attaches its own document.
 */
export interface ComposedEmail {
  to: string[];
  cc: string[];
  bcc: string[];
  from: string;
  subject: string;
  body: string;
  layout: EmailLayoutChoice;
  /** What the mail names as attached: the document, else the added files. Empty when there is none. */
  attachmentName: string;
  extraAttachments: InlineAttachment[];
}

/** A person a Versand goes to, as the list hands it over: `email` is empty when none is known. */
export interface VersandRecipient {
  personKey: string;
  name: string;
  email: string;
}

/**
 * The views of the composer: write the mail, see it rendered, choose the delivery types per recipient
 * (a Versand only, spec 1.145 §4.3), and the email addresses.
 */
type ComposerSegment = 'editor' | 'preview' | 'delivery' | 'post' | 'list';

type AddressFieldKey = 'to' | 'cc' | 'bcc';

/** One accordion of the Verteiler: a recipient field shown one address per line. */
interface AddressField {
  key: AddressFieldKey;
  /** The mail header name, deliberately untranslated. */
  label: string;
  addresses: string[];
  editable: boolean;
  /** A Versand's Bcc cannot be typed into, but an address can be removed: that unticks E-Mail in the Zustellung. */
  removable: boolean;
  placeholder: string;
  errors: string[];
}

@Component({
  selector: 'okr-email-composer-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SvgIconPipe,
    Header, Spinner, RichTextInput, ChangeConfirmation, Checkbox, EmailInput, ErrorNote, TextInput,
    VersandDeliveryTable, PostversandStep, MailLayoutFrame,
    IonContent, IonButton,
    IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonIcon, IonChip, IonLabel, IonNote,
    IonSegment, IonSegmentButton, IonItem, IonAccordionGroup, IonAccordion, IonPopover, IonSpinner,
    VersandAddressList, EmailLayoutPicker,
  ],
  // the Versand's draft: its blocks and the editor's history outlive the editor, which is destroyed whenever the Editor segment closes
  providers: [MailPageDraft],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px; } }
    .segment { padding: 8px 12px 0; }
    .note { display: block; padding: 0 12px 8px; }
    /* a warning note is a filled box (modals.scss): its spacing becomes margin */
    .note[color='warning'] { padding: 4px 8px; margin: 0 12px 8px; }
    .reach-warnings { background: var(--ion-background-color, #ffffff); border-left: 4px solid var(--ion-color-warning); padding: 8px 12px; }
    .reach-warning { display: flex; align-items: flex-start; gap: 8px; color: var(--ion-text-color); font-size: 0.9rem; line-height: 1.4; }
    .reach-warning + .reach-warning { margin-top: 4px; }
    .reach-warning ion-icon { flex: none; font-size: 1.1rem; margin-top: 1px; color: var(--ion-color-warning-shade); }
    .attachments { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
    .attachments .spacer { flex: 1; }
    /* each recipient field its own bordered block, so the accordions do not run into each other */
    .verteiler ion-accordion { margin: 0 0 12px; border: 1px solid var(--ion-border-color, #d0d7de); border-radius: 8px; overflow: hidden; }
    .verteiler ion-accordion ion-item[slot='header'] { --background: var(--ion-color-light); font-weight: 600; }
    .verteiler [slot='content'] { padding: 4px 0 8px; }
    .preview-frame { width: 100%; min-height: 420px; border: 0; background: #ffffff; }
    /* the same height whether the preview is empty, loading or shown: the segment does not jump */
    .preview-card { min-height: 420px; }
    /* Versand (spec 1.176 §8.4): the width of the preview and «Testmail senden» above it */
    .preview-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 12px 0; }
    .preview-bar ion-segment { flex: 0 1 280px; min-width: 0; }
    .preview-bar ion-segment-button { flex: 1 1 0; min-width: 0; }
    .preview-bar .spacer { flex: 1; }
    .preview-bar ion-button { margin: 0; text-transform: none; }
    .preview-bar ion-spinner { width: 16px; height: 16px; margin-inline-end: 8px; }
    .preview-helper { padding: 4px 12px 0; font-size: 0.8rem; text-align: right; }
    .raw-html { margin: 0; padding: 12px; max-height: 70vh; overflow: auto; white-space: pre-wrap; word-break: break-all; font-size: 0.75rem; line-height: 1.4; }
    .preview-card.mobile { background: var(--ion-color-light, #f4f5f8); display: flex; justify-content: center; }
    .preview-card.mobile .preview-frame { max-width: 100%; box-shadow: 0 0 0 1px var(--ion-color-light-shade, #d7d8da); }
    /* Versand (spec 1.176 §8.1): the editor fills the window below the segments, the canvas and the panel scroll on their own */
    ion-content.mail-fill::part(scroll) { display: flex; flex-direction: column; }
    ion-content.mail-fill form { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    .mail-editor { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    .mail-editor > okr-spinner { padding: 16px; }
    /* Versand: the preview fills the window below the segments too, the frame (or the html) scrolls on its own */
    ion-content.mail-fill .preview { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    ion-content.mail-fill .preview .preview-card { flex: 1; min-height: 0; display: flex; }
    ion-content.mail-fill .preview .preview-frame { min-height: 0; height: auto; }
    ion-content.mail-fill .preview .raw-html { flex: 1; max-height: none; }
    .mail-message { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 16px 12px; }
    .mail-head { display: flex; flex-wrap: wrap; align-items: center; gap: 0 16px; padding: 0 8px 4px; }
    .mail-subject { flex: 1 1 320px; min-width: 0; }
    .mail-layout { flex: none; display: flex; flex-wrap: wrap; gap: 8px; }
    .mail-layout ion-button { margin: 0; text-transform: none; }
    .mail-layout ion-spinner { width: 16px; height: 16px; margin-inline-end: 8px; }
    .mail-layouts { --width: min(640px, 94vw); }
    .mail-layouts-content { padding: 12px; }
    .mail-panel { display: flex; flex-direction: column; gap: 12px; padding: 12px; border-top: 1px solid var(--ion-color-light-shade); }
  `],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true"
      [actionIcon]="isVersand() ? 'info-circle' : ''" [actionTitle]="i18n.info_action()" (actionClicked)="showInfo()" />

    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (saveClicked)="send()" (cancelClicked)="revert()" />
    }
    @if (showSendHints()) {
      @if (isVersand() && draft.loaded() && !draft.valid()) {
        <div class="reach-warnings" role="status">
          <div class="reach-warning">
            <ion-icon src="{{ 'warning' | svgIcon }}" />
            <span>{{ blockErrorsText() }}</span>
          </div>
        </div>
      }
      @if (isVersand() && draft.loaded() && eventsGone()) {
        <div class="reach-warnings" role="status">
          <div class="reach-warning">
            <ion-icon src="{{ 'warning' | svgIcon }}" />
            <span>{{ i18n.events_gone() }}</span>
          </div>
        </div>
      }
      @if (isVersand() && draft.loaded() && !draft.hasContent()) {
        <div class="reach-warnings" role="status">
          <div class="reach-warning">
            <ion-icon src="{{ 'warning' | svgIcon }}" />
            <span>{{ i18n.page_no_content() }}</span>
          </div>
        </div>
      }
      @if (anyPost() && !postAllowsSend()) {
        <div class="reach-warnings" role="status">
          <div class="reach-warning">
            <ion-icon src="{{ 'warning' | svgIcon }}" />
            <span>{{ i18n.post_pending() }}</span>
          </div>
        </div>
      }
      @if (reachWarnings().length > 0) {
        <div class="reach-warnings" role="status">
          @for (warning of reachWarnings(); track warning.caleventKey) {
            <div class="reach-warning">
              <ion-icon src="{{ 'warning' | svgIcon }}" />
              <span>{{ reachWarningText(warning) }}</span>
            </div>
          }
        </div>
      }
    }

    <ion-content class="ion-no-padding" [class.mail-fill]="fillWindow()" [scrollY]="!fillWindow()">
      <!-- After a Versand with Post: the letters are built on the server, then downloaded here (P3). -->
      @if (letters(); as letters) {
        <ion-card>
          <ion-card-content>
            @switch (letters.state) {
              @case ('pending') { <okr-spinner /><ion-note>{{ i18n.letters_pending() }}</ion-note> }
              @case ('ready') {
                <ion-button expand="block" (click)="downloadLetters(letters)">
                  <ion-icon src="{{ 'download' | svgIcon }}" slot="start" />
                  {{ i18n.letters_download() }} ({{ letters.count }})
                </ion-button>
                <ion-note class="note">{{ i18n.letters_kept() }}</ion-note>
              }
              @case ('expired') { <ion-note color="warning">{{ i18n.letters_expired() }}</ion-note> }
              @default { <ion-note color="danger">{{ i18n.letters_failed() }}</ion-note> }
            }
            @if ((letters.missing ?? 0) > 0) {
              <ion-note color="warning" class="note">{{ i18n.letters_missing() }} {{ letters.missing }}</ion-note>
            }
          </ion-card-content>
        </ion-card>
      }
      <div class="segment">
        <ion-segment [value]="activeSegment()" (ionChange)="activeSegment.set($any($event.detail.value))">
          <ion-segment-button value="editor"><ion-label>{{ i18n.segment_editor() }}</ion-label></ion-segment-button>
          <!-- the mail as the server renders it: the editor shows the text as typed, the preview the html the recipient gets -->
          <ion-segment-button value="preview"><ion-label>{{ i18n.segment_preview() }}</ion-label></ion-segment-button>
          @if (isVersand()) {
            <ion-segment-button value="delivery"><ion-label>{{ i18n.segment_delivery() }} ({{ versandRows().length }})</ion-label></ion-segment-button>
            @if (anyPost()) {
              <ion-segment-button value="post"><ion-label>{{ i18n.segment_post() }}</ion-label></ion-segment-button>
            }
          }
          <ion-segment-button value="list"><ion-label>{{ i18n.segment_list() }} ({{ recipientCount() }})</ion-label></ion-segment-button>
        </ion-segment>
      </div>

      @if (showForm()) {
        <form novalidate (submit)="$event.preventDefault()">
          <!-- Editor: subject, layout, the message body and its attachments — in that order. -->
          @if (activeSegment() === 'editor') {
            <!-- Versand (spec 1.176 §8.1): the editor of blocks, loaded by the function the opener hands over; head line and panel are this composer's -->
            @if (isVersand()) {
              <div class="mail-editor">
                @if (mailEditorFailed() || !mailEditor()) {
                  <div class="mail-message" role="status">
                    <ion-note color="danger">{{ i18n.page_editor_error() }}</ion-note>
                    @if (mailEditor() && mailContext()) {
                      <ion-button fill="outline" size="small" (click)="retryMailEditor()">{{ i18n.page_editor_retry() }}</ion-button>
                    }
                  </div>
                } @else if (draft.createFailed()) {
                  <ion-note color="danger" class="note">{{ i18n.page_draft_error() }}</ion-note>
                } @else if (draft.loaded()) {
                  @if (mailEditorLoading()) { <okr-spinner /> }
                  <ng-container #mailHost />
                } @else {
                  <okr-spinner />
                }
                @if (draft.saveFailed()) {
                  <ion-note color="danger" class="note">{{ i18n.page_save_error() }}</ion-note>
                }
              </div>
              <!-- the head line above the editor: subject and template (the web version is an option of the Zustellung) -->
              <ng-template #mailHead>
                <div class="mail-head">
                  <div class="mail-subject" (keydown)="onSubjectKey($event)">
                    <okr-text-input [i18n]="subjectI18n()" [value]="subject()"
                      (valueChange)="onFieldChange('subject', $event)"
                      [autofocus]="subjectAutofocus() && subject().trim() === ''" [maxLength]="subjectLength" [readOnly]="false" />
                    <okr-error-note [errors]="subjectErrors()" />
                  </div>
                  <div class="mail-layout">
                    <ion-button fill="outline" size="small" [attr.aria-haspopup]="'dialog'" (click)="openLayouts($event)">
                      {{ i18n.layout_label() }}: {{ layoutLabel() }}
                      <ion-icon slot="end" src="{{ 'chevron-down' | svgIcon }}" aria-hidden="true" />
                    </ion-button>
                    <ion-button size="small" fill="outline" [title]="i18n.test_helper()"
                      [disabled]="testRunning() || isSending() || !draft.loaded() || !hasContent() || !draft.valid()" (click)="sendTestMail()">
                      @if (testRunning()) {
                        <ion-spinner slot="start" name="crescent" aria-hidden="true" />
                        {{ i18n.test_running() }}
                      } @else {
                        <ion-icon slot="start" src="{{ 'send' | svgIcon }}" aria-hidden="true" />
                        {{ i18n.test_send() }}
                      }
                    </ion-button>
                  </div>
                </div>
                <ion-popover class="mail-layouts" [isOpen]="layoutsOpen()" [event]="layoutsEvent()" (didDismiss)="layoutsOpen.set(false)">
                  <ng-template>
                    <div class="mail-layouts-content">
                      <okr-email-layout-picker [label]="i18n.layout_label()" [choices]="layoutChoices()" [labels]="layoutLabels()"
                        [thumbnails]="layoutThumbnails()" [selected]="layout()" (selectedChange)="onLayoutChange($event); layoutsOpen.set(false)" />
                    </div>
                  </ng-template>
                </ion-popover>
              </ng-template>
              <!-- below the block library while no block is selected: the answer-link events and the attachments -->
              <ng-template #mailPanel>
                <div class="mail-panel">
                  <div class="attachments">
                    <ion-label>{{ i18n.attachment_label() }}</ion-label>
                    @if (filename().length > 0) {
                      <ion-chip [outline]="true">
                        <ion-icon src="{{ 'attachment' | svgIcon }}" />
                        <ion-label>{{ filename() }}</ion-label>
                      </ion-chip>
                    }
                    @for (att of extraAttachments(); track att.filename) {
                      <ion-chip [outline]="true">
                        <ion-icon src="{{ 'attachment' | svgIcon }}" />
                        <ion-label>{{ att.filename }}</ion-label>
                        <ion-icon src="{{ 'cancel' | svgIcon }}" (click)="removeAttachment(att.filename)" />
                      </ion-chip>
                    }
                    <span class="spacer"></span>
                    <ion-button fill="outline" size="small" (click)="chooseAttachment(fileInput)">
                      <ion-icon src="{{ 'add' | svgIcon }}" slot="start" />
                      {{ i18n.attachment_add() }}
                    </ion-button>
                    <input #fileInput type="file" hidden (change)="onFileSelected($event)" />
                  </div>
                </div>
              </ng-template>
              <!-- the head and the foot of the chosen template, above and below the blocks (the canvas draws them in place) -->
              <ng-template #mailTop>
                @if (layoutFrameHtml(); as html) { <okr-mail-layout-frame [html]="html" part="top" [title]="layoutLabel()" /> }
              </ng-template>
              <ng-template #mailFoot>
                @if (layoutFrameHtml(); as html) { <okr-mail-layout-frame [html]="html" part="foot" [title]="layoutLabel()" /> }
              </ng-template>
            } @else {
              <ion-card>
                <ion-card-content class="ion-no-padding">
                  <ion-grid>
                    <ion-row>
                      <ion-col size="12">
                        <okr-text-input [i18n]="subjectI18n()" [value]="subject()"
                          (valueChange)="onFieldChange('subject', $event)"
                          [autofocus]="true" [maxLength]="subjectLength" [readOnly]="false" />
                        <okr-error-note [errors]="subjectErrors()" />
                      </ion-col>
                    </ion-row>
                    <ion-row>
                      <ion-col size="12">
                        <okr-email-layout-picker [label]="i18n.layout_label()" [choices]="layoutChoices()" [labels]="layoutLabels()"
                          [thumbnails]="layoutThumbnails()" [selected]="layout()" (selectedChange)="onLayoutChange($event)" />
                      </ion-col>
                    </ion-row>
                    <ion-row>
                      <ion-col size="12">
                        <okr-rich-text-input [i18n]="bodyI18n" [value]="body()" (valueChange)="onFieldChange('body', $event)"
                          [readOnly]="false" [copyable]="true" [errors]="bodyErrors()" />
                      </ion-col>
                    </ion-row>
                    <ion-row>
                      <ion-col size="12">
                        <div class="attachments">
                          <ion-label>{{ i18n.attachment_label() }}</ion-label>
                          @if (filename().length > 0) {
                            <ion-chip [outline]="true">
                              <ion-icon src="{{ 'attachment' | svgIcon }}" />
                              <ion-label>{{ filename() }}</ion-label>
                            </ion-chip>
                          }
                          @for (att of extraAttachments(); track att.filename) {
                            <ion-chip [outline]="true">
                              <ion-icon src="{{ 'attachment' | svgIcon }}" />
                              <ion-label>{{ att.filename }}</ion-label>
                              <ion-icon src="{{ 'cancel' | svgIcon }}" (click)="removeAttachment(att.filename)" />
                            </ion-chip>
                          }
                          <span class="spacer"></span>
                          <ion-button fill="outline" size="small" (click)="chooseAttachment(fileInput)">
                            <ion-icon src="{{ 'add' | svgIcon }}" slot="start" />
                            {{ i18n.attachment_add() }}
                          </ion-button>
                          <input #fileInput type="file" hidden (change)="onFileSelected($event)" />
                        </div>
                      </ion-col>
                    </ion-row>
                  </ion-grid>
                </ion-card-content>
              </ion-card>
            }
          }

          <!-- Preview: the mail as the server renders it, i.e. exactly what the recipient receives. -->
          @if (activeSegment() === 'preview') {
            <ion-card class="preview">
              <div class="preview-bar">
                @if (isVersand()) {
                  <ion-segment [value]="previewWidth()" (ionChange)="onPreviewWidth($event.detail.value)" [attr.aria-label]="i18n.preview_width()">
                    <ion-segment-button value="mobile"><ion-label>{{ i18n.preview_mobile() }}</ion-label></ion-segment-button>
                    <ion-segment-button value="desktop"><ion-label>{{ i18n.preview_desktop() }}</ion-label></ion-segment-button>
                  </ion-segment>
                  <span class="spacer"></span>
                  <ion-button size="small" fill="outline" [disabled]="testRunning() || isSending() || !draft.loaded() || !hasContent() || !draft.valid()" (click)="sendTestMail()">
                    @if (testRunning()) {
                      <ion-spinner slot="start" name="crescent" aria-hidden="true" />
                      {{ i18n.test_running() }}
                    } @else {
                      <ion-icon slot="start" src="{{ 'send' | svgIcon }}" aria-hidden="true" />
                      {{ i18n.test_send() }}
                    }
                  </ion-button>
                } @else {
                  <span class="spacer"></span>
                }
                <!-- the html the server writes, as text: how the content is marked up, apart from its look -->
                <ion-button size="small" [fill]="showRawHtml() ? 'solid' : 'outline'" [title]="i18n.preview_raw()" [attr.aria-label]="i18n.preview_raw()"
                  [attr.aria-pressed]="showRawHtml()" (click)="showRawHtml.set(!showRawHtml())">
                  <ion-icon slot="icon-only" src="{{ 'code' | svgIcon }}" aria-hidden="true" />
                </ion-button>
              </div>
              @if (isVersand()) {
                <ion-note class="note preview-helper">{{ i18n.test_helper() }}</ion-note>
              }
              <ion-card-content class="ion-no-padding preview-card" [class.mobile]="isVersand() && previewWidth() === 'mobile'">
                @if (!hasContent()) {
                  <ion-note class="note">{{ i18n.preview_empty() }}</ion-note>
                } @else if (previewLoading()) {
                  <okr-spinner />
                } @else if (previewFailed()) {
                  <ion-note color="danger" class="note">{{ previewRefusal() ?? i18n.preview_error() }}</ion-note>
                } @else if (showRawHtml()) {
                  <pre class="raw-html">{{ previewRaw() }}</pre>
                } @else {
                  <!-- no scripts; links open in a new tab (allow-popups) outside the sandbox, so they can be tried out -->
                  <iframe class="preview-frame" [title]="i18n.preview_frame()" sandbox="allow-popups allow-popups-to-escape-sandbox" [srcdoc]="previewHtml()"
                    [style.width]="previewFrameWidth()"></iframe>
                }
              </ion-card-content>
            </ion-card>
          }

          <!-- Zustellung (Versand only): the delivery types per recipient, for this Versand. -->
          @if (activeSegment() === 'delivery') {
            <ion-card>
              <ion-card-content class="ion-no-padding">
                @if (!versandLoaded()) {
                  <okr-spinner />
                } @else {
                  @if (versandFailed()) {
                    <ion-note color="warning" class="note">{{ i18n.delivery_error() }}</ion-note>
                  }
                  <!-- the options of this Versand: E-Mail only (then optionally on the dashboard), web version, QR codes in the letters -->
                  <okr-checkbox [i18n]="emailOnlyI18n()" [checked]="emailOnly()" (checkedChange)="onEmailOnlyChange($event)" [readOnly]="false" />
                  @if (emailOnly()) {
                    <okr-checkbox [i18n]="dashboardI18n()" [checked]="showOnDashboard()" (checkedChange)="onDashboardChange($event)" [readOnly]="false" />
                  }
                  <okr-checkbox [i18n]="webVersionI18n()" [checked]="webVersion()" (checkedChange)="onWebVersionChange($event)" [readOnly]="false" />
                  <ion-note class="note">{{ i18n.web_version_helper() }}</ion-note>
                  @if (showQrOption()) {
                    <okr-checkbox [i18n]="qrCodesI18n()" [checked]="letterQrCodes()" (checkedChange)="onQrCodesChange($event)" [readOnly]="false" />
                  }
                  @if (hasHouseholds() && hasEvents()) {
                    <ion-note class="note">{{ i18n.delivery_households_answers() }}</ion-note>
                  }
                  <okr-versand-delivery-table [rows]="versandRows()" [deliveries]="deliveries()" [i18n]="i18n"
                    [active]="activeChannels()" (toggled)="onDeliveryToggle($event.row, $event.channel)" (split)="onSplitHousehold($event)" />
                  @if (postSkipped().length > 0) {
                    <ion-note color="warning" class="note">{{ i18n.post_skipped() }} {{ postSkipped().join(', ') }}</ion-note>
                  }
                  @if (newsletterPostLocked()) {
                    <ion-note class="note">{{ i18n.post_newsletter_locked() }}</ion-note>
                  }
                }
              </ion-card-content>
            </ion-card>
          }

          <!-- Postversand (Versand with at least one letter): Pingen or PDF, delivery, print, sides, price and consent. -->
          @if (activeSegment() === 'post' && anyPost()) {
            <okr-postversand-step [i18n]="i18n" [quote]="postQuote()" [loading]="postLoading()" [error]="postError()"
              [options]="postOptions()" (optionsChange)="onPostOptionsChange($event)"
              [mode]="postMode()" (modeChange)="onPostModeChange($event)"
              [accepted]="postAccepted()" (acceptedChange)="onPostAcceptedChange($event)"
              [canTopUp]="canTopUp()" [canSaveDefaults]="canTopUp()" (saveDefaults)="saveDefaults($event)"
              [pingenAvailable]="pingenAvailable()" [needsSubject]="postNeedsSubject()" (topUp)="topUp()" />
            @if (postPriceChanged()) {
              <ion-note color="warning" class="note">{{ i18n.post_price_changed() }}</ion-note>
            }
          }

          <!-- Verteiler: sender and addresses of the email part. -->
          @if (activeSegment() === 'list') {
            <ion-card>
              <ion-card-content class="ion-no-padding">
                @if (isVersand()) {
                  <ion-note class="note">{{ i18n.list_email_only() }}</ion-note>
                }
                @if (personalMails()) {
                  <ion-note class="note">{{ i18n.list_personal() }}</ion-note>
                }
                @if (recipientCount() === 0) {
                  <ion-note class="note">{{ i18n.list_empty() }}</ion-note>
                }
                <!-- One accordion per address field, one address per line. The labels are the mail header names (not translated). -->
                <ion-accordion-group class="verteiler" [multiple]="true" [value]="openAccordions()">
                  @for (field of addressFields(); track field.key) {
                    <ion-accordion [value]="field.key">
                      <ion-item slot="header">
                        <ion-label>{{ field.label }} ({{ field.addresses.length }})</ion-label>
                      </ion-item>
                      <div slot="content">
                        @if (field.key === 'bcc' && isVersand()) {
                          <ion-note class="note">{{ i18n.bcc_from_delivery() }}</ion-note>
                          @if (sharedEmails() > 0) {
                            <ion-note class="note">{{ sharedEmailsNote() }}</ion-note>
                          }
                        }
                        <okr-versand-address-list [addresses]="field.addresses" [editable]="field.editable" [removable]="field.removable"
                          [label]="field.label" [placeholder]="field.placeholder"
                          [addLabel]="field.label" [removeLabel]="i18n.list_remove()" [copyLabel]="i18n.list_copy()"
                          (added)="addAddresses(field.key, $event)" (removed)="removeAddress(field.key, $event)"
                          (copied)="showToast(i18n.copy_conf(), 'success')" />
                        <okr-error-note [errors]="field.errors" />
                      </div>
                    </ion-accordion>
                  }
                  <ion-accordion value="from">
                    <ion-item slot="header">
                      <ion-label>From: ({{ from() ? 1 : 0 }})</ion-label>
                    </ion-item>
                    <div slot="content">
                      <okr-email [i18n]="fromI18n()" [value]="from()"
                        (valueChange)="onFieldChange('from', $event)" [readOnly]="fromLocked()" />
                      <okr-error-note [errors]="fromErrors()" />
                      @if (fromWarning(); as warning) {
                        <ion-note color="warning" class="note">{{ warning }}</ion-note>
                      }
                    </div>
                  </ion-accordion>
                </ion-accordion-group>
              </ion-card-content>
            </ion-card>
          }
        </form>
      }
    </ion-content>
  `,
})
export class EmailComposerModal {
  private readonly appStore = inject(APP_STORE_MIN);
  private readonly docEmailService = inject(DocEmailService);
  private readonly templateService = inject(TemplateService);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly alertController = inject(AlertController);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly i18nService = inject(I18nService);
  private readonly router = inject(Router);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);
  private readonly filePicker = inject(FILE_SOURCE_PICKER, { optional: true });
  private readonly mailPageService = inject(MailPageService);
  private readonly mailingService = inject(MailingService);
  /** The modal this composer is shown in; absent when it is rendered elsewhere (then nothing asks before it goes). */
  private readonly overlay = inject(IonModalToken, { optional: true });
  /** A Versand's content: the draft page `mailPages/{pk}` (spec 1.172), created when the composer opens. */
  protected readonly draft = inject(MailPageDraft);
  protected readonly i18n = this.i18nService.translateAll(EMAIL_COMPOSER_I18N_KEYS) as EmailComposerI18n;

  /** the body has no label of its own; the subject above introduces it */
  protected readonly bodyI18n: TextareaInputI18n = { name: 'body', label: '', placeholder: '' };
  /** Set when the modal closes: stops waiting for the letters. */
  private destroyed = false;

  // inputs
  public readonly to            = input<string>('');
  public readonly cc            = input<string>('');
  public readonly bcc           = input<string>('');
  public readonly recipientName = input<string | undefined>(undefined);
  /** Storage path of a generated document to attach. Empty when composing a plain mail. */
  public readonly storagePath   = input<string>('');
  /** Filename of that document — drives the attachment chip and the subject prefix. */
  public readonly filename      = input<string>('');
  public readonly outputFormat  = input<'pdf' | 'docx' | 'html'>('pdf');
  /** Prefilled sender, subject and body (HTML); empty = the composer's own defaults. */
  public readonly fromDefault    = input<string>('');
  public readonly subjectDefault = input<string>('');
  public readonly bodyDefault    = input<string>('');
  /** Preselected Vorlage (key of an email layout); without effect while the tenant does not offer it. */
  public readonly layoutDefault  = input<EmailLayoutChoice>('standard');
  /** Greeting of the one recipient («Liebe Anna»), shown by a Vorlage that has a place for it. */
  public readonly greeting       = input<string>('');
  /** Year of the attached receipt («2026»), shown by a Vorlage that has a place for it. */
  public readonly receiptYear    = input<string>('');
  /** Prefilled blocks of a Versand mail (e.g. a news article sent as it is); win over `bodyDefault`. Empty = the composer's own. */
  public readonly blocksDefault  = input<MailBlock[]>([]);
  /** The server decides the sender (a group admin's mail): show it, but don't let it be changed. */
  public readonly fromLocked     = input<boolean>(false);
  /**
   * Sends the mail instead of the generic document mailer (e.g. an invoice, whose PDF and sent mark the
   * server handles). It throws to report a failure; the composer then stays open with the error.
   */
  public readonly sendHandler    = input<((mail: ComposedEmail) => Promise<void>) | undefined>(undefined);
  /**
   * The persons of a Versand (spec 1.145). Set, the composer shows the Zustellung segment and derives
   * the Bcc from it; unset, it is a plain document mail with hand-typed addresses.
   */
  public readonly versandRecipients = input<VersandRecipient[] | undefined>(undefined);
  /** A group admin's Versand: the server only answers for the group's members. */
  public readonly groupKey       = input<string>('');
  /**
   * `groupKey` names a newsletter (spec 1.169 §5.6): the recipients are its subscribers. A member admin or
   * privileged user keeps Post; the newsletter's own admins get the group-admin channels, like a group admin.
   */
  public readonly newsletter     = input<boolean>(false);
  /** The events a Versand may attach with answer links (empty on a group admin's path: field hidden). */
  public readonly versandEvents  = input<VersandEvent[]>([]);
  /** groupKey → personKeys of its members, for the «not in the group» note. */
  public readonly membersByGroup = input<Record<string, string[]>>({});
  /**
   * A Versand's editor of blocks (spec 1.176 §10): `loadMailEditor` of `@okr/cms-article-feature`, handed over by `openBulkEmailFlow`, so
   * that this lib does not depend on the editor and no other use of the composer loads it. Required for a Versand: without it the editor
   * segment says that the editor could not be loaded.
   */
  public readonly mailEditor = input<(() => Promise<Type<unknown>>) | undefined>(undefined);
  /** What the editor reads about the tenant (calendars, events, articles, website), from the same opener. */
  public readonly mailContext = input<MailEditorContext | undefined>(undefined);

  protected readonly activeSegment = signal<ComposerSegment>('editor');

  // form model + signal-forms validation
  protected readonly formData = linkedSignal<EmailComposerFormModel>(() => this.buildInitial());
  protected readonly extraAttachments = signal<InlineAttachment[]>([]);
  /** What the mail names as «Beilage»: the document, else the added files. Empty without an attachment. */
  protected readonly attachmentName = computed(() =>
    this.filename() || this.extraAttachments().map((a) => a.filename).join(', '));
  protected readonly isVersand = computed(() => this.versandRecipients() !== undefined);
  /**
   * Anlässe: the events the Anmeldung blocks of the mail ask about, in reading order; every E-Mail recipient gets their own mail
   * with a personal answer link in each block. The server requires exactly these (`sendMailing`).
   */
  protected readonly caleventKeys = computed(() => this.isVersand() ? mailRegistrationKeys(this.draft.blocks()) : [],
    { equal: (a, b) => a.join('\n') === b.join('\n') });
  /** the offered events among them; one that is not offered any more is `eventsGone` */
  protected readonly chosenEvents = computed(() => {
    const offered = new Map(this.versandEvents().map((event) => [event.caleventKey, event]));
    return this.caleventKeys().flatMap((key) => offered.get(key) ?? []);
  });
  protected readonly hasEvents = computed(() => this.caleventKeys().length > 0);
  /** an Anmeldung block asks about an event that is not open for answers (any more): the server would refuse the send */
  protected readonly eventsGone = computed(() => this.chosenEvents().length < this.caleventKeys().length);
  /**
   * Every recipient gets their own mail: with chosen events (answer link) and on every newsletter send (unsubscribe
   * link). There is no Cc then, and the address in «An» is the reply address; the server refuses a Cc on a newsletter.
   */
  protected readonly personalMails = computed(() => this.hasEvents() || this.newsletter());

  // an attachment gives the mail content without a body, and personal mails hide the Cc: validateVestTree cannot pass either to the suite
  // A Versand's content is its page, not the body: the body rule must not block it (canSend asks the page instead).
  private readonly suiteWithContext = (model: EmailComposerFormModel) =>
    emailComposerValidations(model, this.attachmentName().length > 0 || this.isVersand(), this.personalMails());
  protected readonly composerForm = form(this.formData, (path) =>
    validateVestTree(path, this.suiteWithContext as any));
  private readonly validationResult = vestErrors(this.composerForm);
  protected readonly bodyErrors = computed(() => this.validationResult().getErrors('body'));
  protected readonly subjectErrors = computed(() => this.validationResult().getErrors('subject'));
  protected readonly fromErrors = computed(() => this.validationResult().getErrors('from'));
  protected readonly toErrors = computed(() => this.validationResult().getErrors('to'));
  protected readonly ccErrors = computed(() => this.validationResult().getErrors('cc'));
  protected readonly bccErrors = computed(() => this.validationResult().getErrors('bcc'));

  /** template caps: the suite sets none on these fields, so they only bound typing */
  protected readonly subjectLength = 100;

  // Versand (spec 1.145 §4.3): rows and ticks of the Zustellung table, loaded once from the server
  protected readonly versandRows = signal<VersandRow[]>([]);
  protected readonly deliveries = signal<VersandDeliveries>({});
  private initialDeliveries: VersandDeliveries = {};
  private initialRows: VersandRow[] = [];
  /** The rows and ticks per person, before households are combined (spec 1.168 §6.1). */
  private baseRows: VersandRow[] = [];
  private baseDeliveries: VersandDeliveries = {};
  /** The households touching this Versand, as the server answered. */
  private households: MailingHousehold[] = [];
  /** The households the sender split for this Versand («einzeln zustellen»): delivered per member. */
  protected readonly split = signal<ReadonlySet<string>>(new Set());
  /** Whether any household touches this Versand (for the «own letter with events» hint). */
  protected readonly hasHouseholds = signal(false);
  /**
   * Whether the rows were last combined for a Versand with answers (events): then no household is combined, every
   * member answers for themself (ruling 15). `initialAnswers` is the state of the rows loaded first.
   */
  private appliedAnswers = false;
  private initialAnswers = false;
  protected readonly versandLoaded = signal(false);
  /**
   * «Versand nur via E-Mail»: Post and In-App cannot be ticked. A group admin never has Post: the letters
   * would carry members' postal addresses (spec 1.145 §6.1).
   */
  protected readonly emailOnly = signal(false);
  /** With «Versand nur via E-Mail»: the message also appears on the recipients' dashboard (no push). */
  protected readonly showOnDashboard = signal(true);
  /** Each letter ends with the chosen events, each with a QR code of the recipient's answer link. */
  protected readonly letterQrCodes = signal(false);
  /** The Post and In-App ticks from before «Versand nur via E-Mail»: they come back when it is switched off. */
  private ticksBeforeEmailOnly: VersandDeliveries = {};
  protected readonly activeChannels = computed(() => {
    if (this.emailOnly()) return EMAIL_ONLY_MAILING_CHANNELS;
    if (!this.groupKey()) return ACTIVE_MAILING_CHANNELS;
    return this.newsletter() && this.mayPostNewsletter() ? ACTIVE_MAILING_CHANNELS : GROUP_ADMIN_MAILING_CHANNELS;
  });
  /** The server's elevated roles: they may send a newsletter by post (`newsletterSendCheck`). */
  private readonly mayPostNewsletter = computed(() =>
    hasRole('memberAdmin', this.appStore.currentUser()) || hasRole('privileged', this.appStore.currentUser()));
  /** A newsletter admin's Versand: the Post column stays locked, and a note says why. */
  protected readonly newsletterPostLocked = computed(() => this.newsletter() && !this.mayPostNewsletter() && !this.emailOnly());
  protected readonly anyPost = computed(() => hasPostDelivery(this.deliveries()));
  /** The QR option only makes sense with letters to print and events to answer. */
  protected readonly showQrOption = computed(() => this.anyPost() && this.hasEvents());
  /** The attachments left out of the letters while somebody is ticked under Post. */
  protected readonly postSkipped = computed(() => {
    if (!this.anyPost()) return [];
    const doc = this.filename() ? [{ filename: this.filename(), contentType: this.outputFormat() === 'pdf' ? 'application/pdf' : '' }] : [];
    return nonPdfAttachmentNames([...doc, ...this.extraAttachments()]);
  });
  // Postversand via Pingen (spec 1.150 §6.2): the options, the price the server quoted and the sender's consent to it
  protected readonly postMode = signal<PostMode>('pingen');
  /** Start from what the tenant set as default (`AppConfig.post*`); the sender may change them for this Versand. */
  protected readonly postOptions = signal<PostOptions>(this.tenantPostOptions());
  protected readonly postQuote = signal<PostQuote | undefined>(undefined);
  protected readonly postLoading = signal(false);
  protected readonly postError = signal<string | undefined>(undefined);
  protected readonly postAccepted = signal(false);
  /** The server refused the price the sender saw: it is quoted again and must be accepted again. */
  protected readonly postPriceChanged = signal(false);
  /** False once the server says Pingen is not available here (no credit set up, or no right to post): only the PDF download is left. */
  protected readonly pingenAvailable = signal(true);
  protected readonly canTopUp = computed(() => hasRole('admin', this.appStore.currentUser()));
  /** The persons ticked under Post. */
  protected readonly postKeys = computed(() => {
    const deliveries = this.deliveries();
    return this.versandRows()
      .filter((row) => (deliveries[row.personKey] ?? []).includes(DeliveryChannel.Post))
      .map((row) => row.personKey);
  }, { equal: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) });
  private quoteTimer: ReturnType<typeof setTimeout> | undefined;
  /** Number of the latest quote request: a response with an older number is dropped. */
  private quoteRequest = 0;
  /** The letters of a sent Versand with Post recipients; undefined before sending or without Post. */
  protected readonly letters = signal<MailingLetters | undefined>(undefined);
  /** The server could not answer: every person with an email address is mailed, nothing else. */
  protected readonly versandFailed = signal(false);

  protected readonly isDirty = signal(false);
  protected readonly isSending = signal(false);
  /** Without an attached document this is a plain mail, not "send document". */
  protected readonly headerTitle = computed(() => {
    const title = this.isVersand() || this.filename().length === 0 ? this.i18n.title_plain() : this.i18n.title();
    const progress = this.progress();
    return progress ? `${title} — ${progress}` : title;
  });

  /** "<block>/<blocks>" while a chunked bulk send is running, empty for a single message. */
  protected readonly progress = signal('');
  protected readonly showForm = signal(true);

  /** Per chosen group event: the E-Mail recipients outside that group (they can still answer). */
  protected readonly reachWarnings = computed(() => {
    const deliveries = this.deliveries();
    const emailKeys = this.versandRows()
      .filter((row) => (deliveries[row.personKey] ?? []).includes(DeliveryChannel.Email))
      .map((row) => row.personKey);
    return groupReachWarnings(this.chosenEvents(), emailKeys, this.membersByGroup());
  });
  /** The caller's Vorlage already holds the whole text (e.g. a Gönnerbestätigung): the mail can go out without a change. */
  private readonly isReadyMade = computed(() => this.layoutDefault() !== 'standard' && this.layout() === this.layoutDefault());
  /** The Senden toolbar appears once something changed (or the mail came ready-made) and the mail can go out (canSend). */
  protected readonly showConfirmation = computed(() => this.showSendHints() && this.canSend());
  /** After the first change the reach and post hints explain how (or why not yet) the mail is sent. */
  protected readonly showSendHints = computed(() => (this.isDirty() || this.isReadyMade()) && !this.isSending() && !this.letters());
  /** A valid form; a Versand also needs its Zustellung loaded and at least one ticked recipient. */
  protected readonly canSend = computed(() =>
    this.composerForm().valid()
    && (!this.isVersand() || (this.versandLoaded() && versandDeliveries(this.versandRows(), this.deliveries()).length > 0
      && this.draft.hasContent() && this.draft.valid() && !this.eventsGone()))
    && this.postAllowsSend());
  /** Post by download is free; by Pingen the sender needs a sufficient, accepted price. */
  private readonly postAllowsSend = computed(() => {
    if (!this.anyPost() || this.postMode() === 'download') return true;
    const quote = this.postQuote();
    return this.pingenAvailable() && !this.postLoading() && !!quote && quote.letters > 0 && quote.sufficient && this.postAccepted();
  });

  // field accessors
  protected readonly from     = computed(() => this.formData().from);
  protected readonly subject  = computed(() => this.formData().subject);
  /** The server refuses to price letters without a subject (it is printed in them): no request until there is one. */
  protected readonly postNeedsSubject = computed(() => this.subject().trim().length === 0);
  protected readonly body     = computed(() => this.formData().body);
  protected readonly layout   = computed(() => this.formData().layout);
  private readonly mailGreeting = computed(() => personalMailGreeting(this.greeting(), this.formData().to, this.formData().bcc));

  /** Vorlage: standard and plain first, then the tenant's further email layouts by name (spec 1.145). */
  private readonly emailTemplates = toSignal(this.templateService.listEmailTemplates(), { initialValue: [] });
  private readonly layoutOptions = computed(() => emailLayoutOptions(this.emailTemplates(), this.appStore.tenantId()));
  protected readonly layoutChoices = computed<EmailLayoutChoice[]>(() => [...LAYOUT_CHOICES, ...this.layoutOptions().map((o) => o.key)]);
  protected readonly layoutLabels = computed(() => [
    this.i18n.layout_standard(), this.i18n.layout_plain(), ...this.layoutOptions().map((o) => o.name),
  ]);

  /**
   * Miniatures of the layouts for the Vorlage cards: each rendered once per opened composer, with a sample
   * text (not the draft, so they do not re-render while typing). Missing = still loading, '' = failed.
   */
  protected readonly layoutThumbnails = signal<Record<string, SafeHtml | ''>>({});
  private readonly thumbnailsRequested = new Set<string>();

  /**
   * The Verteiler accordions: To, CC (hidden for personal mails: events or a newsletter) and BCC,
   * each address on its own line. A Versand derives the BCC from the Zustellung, so it is read-only there.
   */
  protected readonly addressFields = computed<AddressField[]>(() => {
    const fd = this.formData();
    const fields: AddressField[] = [
      { key: 'to', label: 'To:', addresses: parseEmails(fd.to), editable: true, removable: true, placeholder: this.i18n.to_placeholder(), errors: this.toErrors() },
    ];
    if (!this.personalMails()) {
      fields.push({ key: 'cc', label: 'Cc:', addresses: parseEmails(fd.cc), editable: true, removable: true, placeholder: this.i18n.to_placeholder(), errors: this.ccErrors() });
    }
    fields.push({ key: 'bcc', label: 'Bcc:', addresses: parseEmails(fd.bcc), editable: !this.isVersand(), removable: true, placeholder: this.i18n.to_placeholder(), errors: this.bccErrors() });
    return fields;
  });
  /** E-Mail ticks whose address another ticked person already has: the E-Mail column counts them, the Bcc not. */
  protected readonly sharedEmails = computed(() => sharedEmailCount(this.versandRows(), this.deliveries()));
  protected readonly sharedEmailsNote = computed(() => fill(this.i18n.list_shared(), { count: this.sharedEmails() }));
  protected readonly recipientCount = computed(() => this.addressFields().reduce((n, f) => n + f.addresses.length, 0));
  /** To and From open by default; a long BCC list stays folded. */
  protected readonly openAccordions = signal<string[]>(['to', 'from']);

  /**
   * Domain the mail provider has verified as a sender. The app is served from `app.<domain>` while
   * mail leaves the apex, so `emailDomain` wins over `appDomain` when the tenant sets it.
   */
  protected readonly senderDomain = computed(() => {
    const cfg = this.appStore.appConfig();
    return (cfg.emailDomain || cfg.appDomain || '').toLowerCase();
  });

  protected readonly fromWarning = computed(() => {
    const from = this.formData().from?.trim() ?? '';
    if (from.length === 0) return '';
    const expected = this.senderDomain();
    return isSenderDomainAllowed(from, expected)
      ? ''
      : `${this.i18n.from_warning()} ${expected || this.i18n.from_unknown()}`;
  });

  protected readonly hasContent = computed(() =>
    this.attachmentName().length > 0
    || (this.isVersand() ? this.draft.hasContent() : emailBodyHasContent(this.formData().body ?? '')));

  /**
   * What the server renders as one value: the blocks and subject, layout and web version of the page. A change of the selection or a
   * stored copy of what was typed does not change it, so the preview and the price are not asked for twice.
   */
  private readonly pageVersion = computed(() => JSON.stringify([this.draft.blocks(), this.draft.meta()]));
  /** The blocks alone: a change of them makes the composer dirty (subject, layout and web version do that on their own). */
  private readonly blocksVersion = computed(() => JSON.stringify(this.draft.blocks()));
  /** `blocksVersion` when the draft was loaded: a later difference means the sender changed the mail. */
  private pageBaseline: string | undefined;
  /** Resolves once the draft page exists (or failed); a dismiss waits for it before discarding the draft. */
  private draftReady: Promise<void> | undefined;
  /** «Zurücksetzen» is replacing the draft: the old page vanishing is not a change of the sender's. */
  private draftResetting = false;
  /** Set as soon as `sendMailing` accepted the Versand: the page is then the mailing's and must stay. */
  private sent = false;
  /** A Versand send under way (flush + `sendMailing`); settles, never rejects, and marks `sent` on success. */
  private sendInFlight: Promise<void> | undefined;
  /** The close question was answered with «Entwurf behalten» or «Verwerfen»: the dismiss that follows goes through. */
  private closeAnswered = false;
  /** The close question (or the one of «Zurücksetzen») is open: a second close waits for its answer instead of asking twice. */
  private askingClose = false;
  /** A chosen draft or copy is replacing the new empty draft; a close waits for it (it must not see «no content» meanwhile). */
  private picking: Promise<void> | undefined;
  /** The sender is confirming the recipients of a send: a close is refused with a note. */
  private confirmingRecipients = false;

  /**
   * Where the cursor starts (spec 1.176 §8.1): a mail needs a subject first, so an empty subject takes the focus when the editor
   * opens the first time; with a subject the draft starts with its first text selected, which the editor opens with the cursor in it.
   */
  protected readonly subjectAutofocus = signal(true);

  // the editor of a Versand (spec 1.176 §10), created in the editor segment and destroyed with it
  private readonly mailHost = viewChild('mailHost', { read: ViewContainerRef });
  private readonly mailHead = viewChild<TemplateRef<unknown>>('mailHead');
  private readonly mailPanel = viewChild<TemplateRef<unknown>>('mailPanel');
  private readonly mailTop = viewChild<TemplateRef<unknown>>('mailTop');
  private readonly mailFoot = viewChild<TemplateRef<unknown>>('mailFoot');
  /**
   * The chosen template rendered around a marker where the mail goes (`withLayoutSlot`): the editor shows its head and foot around the
   * blocks. Undefined while it loads or when it could not be had; the editor then shows its plain strips.
   */
  protected readonly layoutFrameHtml = signal<string | undefined>(undefined);
  /** Number of the latest frame request: a response for an older template is dropped. */
  private layoutFrameRequest = 0;
  private hostRef: ComponentRef<unknown> | undefined;
  private hostCreating = false;
  /** The editor's chunk could not be loaded (offline, a stale release): a message with «Erneut versuchen»; the draft is untouched. */
  protected readonly mailEditorFailed = signal(false);
  protected readonly mailEditorLoading = signal(false);
  /** A Versand's editor and preview segments fill the window; every other view scrolls as before. */
  protected readonly fillWindow = computed(() =>
    this.isVersand() && (this.activeSegment() === 'editor' || this.activeSegment() === 'preview'));
  /** The hint while a block is invalid: how many blocks, or the mail as a whole (too many blocks). */
  protected readonly blockErrorsText = computed(() => {
    if (this.draft.errorCount() > 0) return fill(this.i18n.page_block_errors(), { count: this.draft.errorCount() });
    return this.draft.blocks().length > ARTICLE_BLOCKS_MAX ? this.i18n.page_blocks_invalid() : this.i18n.page_mail_invalid();
  });
  /** The template's name on the button of the head line. */
  /** the width on a desktop of the chosen Vorlage (`mailWidth`): the editor's canvas is as wide as the mail */
  private readonly mailWidth = computed(() => layoutMailWidthOf(this.emailTemplates(), this.layout(), this.appStore.tenantId()));
  protected readonly layoutLabel = computed(() => this.layoutLabels()[this.layoutChoices().indexOf(this.layout())] ?? '');
  protected readonly layoutsOpen = signal(false);
  protected readonly layoutsEvent = signal<Event | undefined>(undefined);
  /** What the page keeps besides its blocks, as the composer has it now. */
  private readonly meta = computed<MailPageMeta>(() => ({ subject: this.subject(), layout: this.layout(), webVersion: this.webVersion() }));

  /** «Webversion anbieten» (spec 1.172 R4): on for a newsletter, else off, until the sender switches it. */
  private readonly webVersionChoice = signal<boolean | undefined>(undefined);
  private readonly groupIsNewsletter = computed(() => {
    if (this.newsletter()) return true;
    const groupKey = this.groupKey();
    return !!groupKey && this.appStore.allGroupsAndChats().some((g) => g.okey === groupKey && g.kind === 'newsletter');
  });
  protected readonly webVersion = computed(() => this.webVersionChoice() ?? this.groupIsNewsletter());

  /**
   * The outgoing message as the server renders it (`renderEmailPreview`, the renderer that sends).
   * The HTML comes back sanitised from the server; the iframe is sandboxed on top of that.
   */
  protected readonly previewHtml = signal<SafeHtml | string>('');
  /** the same html as text, for the «code» toggle of the preview: shown, never run */
  protected readonly previewRaw = signal('');
  protected readonly showRawHtml = signal(false);
  protected readonly previewLoading = signal(false);
  /** The preview could not be fetched; sending stays possible. */
  protected readonly previewFailed = signal(false);
  /** Why the server refused to render the mail page (no content, sent, gone, …); undefined = a generic failure. */
  protected readonly previewRefusal = signal<string | undefined>(undefined);
  /** Number of the latest preview request: a response with an older number is dropped. */
  private previewRequest = 0;
  /** The width of a Versand's preview (spec 1.176 §8.4): a phone of 390 px, or the window. */
  protected readonly previewWidth = signal<PreviewWidth>('desktop');
  protected readonly previewFrameWidth = computed(() =>
    this.isVersand() && this.previewWidth() === 'mobile' ? `${PREVIEW_MOBILE_WIDTH}px` : '100%');
  /** «Testmail senden» runs: a second press is ignored, a close waits for it. */
  protected readonly testRunning = signal(false);
  /** The test mail under way (flush + `sendTestMailing`); settles, never rejects. */
  private testInFlight: Promise<void> | undefined;
  /** The close question was answered with «Verwerfen»: the end of the composer deletes the draft (else only an empty one). */
  private discardChosen = false;
  /** A block the server refused: opened in the editor as soon as it is there. */
  private pendingOpen: string | undefined;
  /** When the note «could not be saved» was last shown (ms): one flush failing for preview, price and test shows it once. */
  private saveErrorShownAt = 0;

  // adapters at the shared/ui boundary (these components define their own minimal i18n interfaces)
  protected readonly fromI18n = computed(() => ({
    // no visible label: the accordion header says From:, a second «Von» label only confused
    name: 'from', label: '', placeholder: this.i18n.from_placeholder(),
  } as EmailInputI18n));
  protected readonly subjectI18n = computed(() => ({
    name: 'subject', label: this.i18n.subject_label(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly emailOnlyI18n = computed(() => ({
    name: 'emailOnly', label: this.i18n.delivery_email_only(), helper: '',
  } as CheckboxI18n));
  protected readonly dashboardI18n = computed(() => ({
    name: 'showOnDashboard', label: this.i18n.delivery_dashboard(), helper: '',
  } as CheckboxI18n));
  protected readonly webVersionI18n = computed(() => ({
    // the helper is shown below the switch at all times (not only with «Hilfetexte anzeigen»): it says who can read it
    name: 'webVersion', label: this.i18n.web_version_label(), helper: '',
  } as CheckboxI18n));
  protected readonly qrCodesI18n = computed(() => ({
    name: 'letterQrCodes', label: this.i18n.delivery_qr_codes(), helper: '',
  } as CheckboxI18n));
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.revert(), save: this.i18n.send(),
  } as ChangeConfirmationI18n));

  constructor() {
    // while a send runs, the editor cannot change the mail: the server sends the page as flushed
    this.draft.lockWhile(() => this.isSending());
    // The Postversand segment exists only while someone gets a letter: once the last one is unticked, go back to Zustellung.
    effect(() => {
      if (this.activeSegment() === 'post' && !this.anyPost()) this.activeSegment.set('delivery');
    });
    // The subject prefix resolves asynchronously, so buildInitial() may have run before it arrived
    // (it reads the prefix untracked — a tracked read would let a late translation reset the whole
    // form, wiping user input). Patch the subject in once the prefix lands, and only while the form
    // is still pristine.
    effect(() => {
      const prefix = this.i18n.subject_prefix();
      if (prefix.length === 0 || this.filename().length === 0 || this.subjectDefault().length > 0) return;
      untracked(() => {
        if (this.isDirty()) return;
        this.formData.update((vm) => ({ ...vm, subject: `${prefix} ${this.filename()}` }));
      });
    });
    // The tenant's layouts arrive after the form is built: preselect the wanted one then, while the form is still pristine.
    effect(() => {
      const layout = this.initialLayout();
      untracked(() => {
        if (!this.isDirty() && layout !== this.layout()) this.formData.update((vm) => ({ ...vm, layout }));
      });
    });
    // A Versand: the template's head and foot for the editor, again whenever another template is chosen; the editor gets them as they come.
    effect(() => {
      if (!this.isVersand()) return;
      const layout = this.layout();
      untracked(() => void this.loadLayoutFrame(layout));
    });
    effect(() => {
      this.layoutFrameHtml();
      this.mailWidth();
      untracked(() => { if (this.hostRef) this.setLayoutFrame(this.hostRef); });
    });
    // The preview is fetched every time its segment opens and again if what it shows changes while it is
    // open (layout, body, attachment name). Reads happen here, the request itself runs untracked.
    effect(() => {
      const open = this.activeSegment() === 'preview';
      const body = this.body();
      const layout = this.layout();
      const attachmentName = this.attachmentName();
      const greeting = this.mailGreeting();
      const events = this.chosenEvents();
      // only a Versand shows the newsletter's unsubscribe line and the web version: no other composer asks again for them
      const groupKey = this.isVersand() ? this.groupKey() : '';
      const webVersion = this.isVersand() ? this.webVersion() : false;
      this.pageVersion();
      untracked(() => {
        if (open && this.hasContent()) {
          void this.loadPreview(body, layout, attachmentName, events, { groupKey, webVersion, greeting });
        } else {
          this.previewRequest++;       // leaving the preview (or nothing to show): a late response is stale
          this.previewLoading.set(false);
          this.previewFailed.set(false);
        }
      });
    });
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      clearTimeout(this.quoteTimer);
      // Closed without sending (close icon, back button, swipe, «Guthaben aufladen», a teardown): the draft may still be being created,
      // and a send or a test mail under way is awaited first (the header close stays active meanwhile). A sent page belongs to its
      // mailing (the rules forbid deleting it). An unsent draft is deleted only when it is empty or the sender chose «Verwerfen»; a
      // forced dismiss or a teardown keeps one with content (spec 1.176 §13; the nightly reap removes it after 30 days).
      if (this.isVersand() && !this.sent) {
        void (this.draftReady ?? Promise.resolve()).then(() => this.sendInFlight).then(() => this.testInFlight)
          .then(() => this.sent ? undefined : this.draft.leave(this.discardChosen))
          .catch((err) => console.warn('EmailComposerModal: could not discard the draft page', err));
      }
    });
    // A Versand composes a page (spec 1.172): its draft is created once, with the prefilled body as its first text. Meanwhile the
    // start step looks for the sender's drafts and earlier mails (spec 1.176 §8.5).
    effect(() => {
      if (!this.isVersand() || this.draftReady) return;
      untracked(() => {
        this.draftReady = this.createDraft();
        void this.offerStart();
      });
    });
    // Closing a Versand with content asks first (spec 1.176 §8.5): the close icon, the back button and the swipe all go through here.
    // Every other use of the composer closes as before.
    effect(() => {
      if (!this.isVersand() || !this.overlay) return;
      untracked(() => { if (this.overlay) this.overlay.canDismiss = () => this.mayClose(); });
    });
    // The page keeps subject, layout and web version (spec 1.176 §8.5): written with the blocks.
    effect(() => {
      const meta = this.meta();
      if (!this.draft.loaded()) return;
      untracked(() => this.draft.setMeta(meta));
    });
    // The editor of a Versand: created when its segment shows the place for it, with the draft loaded. Never for another use of the composer.
    effect(() => {
      const anchor = this.mailHost();
      const wanted = mailEditorWanted({
        isVersand: this.isVersand(), segment: this.activeSegment(), draftLoaded: this.draft.loaded(), hasLoader: !!this.mailEditor(),
      });
      untracked(() => { if (wanted && anchor && !this.hostRef) void this.createMailEditor(); });
    });
    // Any change of the blocks makes the composer dirty, like a change of the body (the send bar appears).
    effect(() => {
      const version = this.blocksVersion();
      if (!this.draft.loaded()) return;
      untracked(() => {
        if (this.draftResetting) return;
        if (this.pageBaseline === undefined) this.pageBaseline = version;
        else if (version !== this.pageBaseline) this.isDirty.set(true);
      });
    });
    // The price of the letters: asked when Post is ticked and again (debounced) whenever what it depends on changes.
    // Any change of the options or the draft also withdraws the consent to the price shown before.
    effect(() => {
      const wanted = this.anyPost() && this.postMode() === 'pingen' && this.pingenAvailable() && !this.letters();
      const keys = this.postKeys();
      const options = this.postOptions();
      const needsSubject = this.postNeedsSubject();
      this.subject(); this.body(); this.pageVersion(); this.caleventKeys(); this.letterQrCodes();
      this.filename(); this.storagePath(); this.extraAttachments();
      untracked(() => {
        clearTimeout(this.quoteTimer);
        this.quoteRequest++;                          // a response still in flight is stale
        this.postAccepted.set(false);
        if (!wanted || needsSubject || keys.length === 0 || !isBrowser(this.platformId)) {
          this.postLoading.set(false);
          this.postQuote.set(undefined);
          return;
        }
        this.postLoading.set(true);
        this.quoteTimer = setTimeout(() => void this.loadQuote(keys, options), QUOTE_DEBOUNCE_MS);
      });
    });
    // The Vorlage thumbnails: every layout once, as soon as it is offered (tenant layouts arrive later).
    effect(() => {
      const choices = this.layoutChoices();
      const sample = this.i18n.layout_sample();
      if (sample.length === 0) return;
      untracked(() => {
        if (!isBrowser(this.platformId)) return;
        for (const layout of choices) {
          if (this.thumbnailsRequested.has(layout)) continue;
          this.thumbnailsRequested.add(layout);
          void this.loadThumbnail(layout, sample);
        }
      });
    });
    // Events with answer links: households are not combined (each member answers for themself, ruling 15).
    effect(() => {
      const hasAnswers = this.hasEvents();
      untracked(() => {
        if (this.versandLoaded() && hasAnswers !== this.appliedAnswers) this.reapplyHouseholds(hasAnswers);
      });
    });
    // The Zustellung table: asked once per opened Versand. The request runs untracked.
    effect(() => {
      const persons = this.versandRecipients();
      const groupKey = this.groupKey();
      if (!persons) return;
      untracked(() => void this.loadVersand(persons, groupKey));
    });
  }

  private async loadVersand(persons: VersandRecipient[], groupKey: string): Promise<void> {
    let channels;
    let households: MailingHousehold[] = [];
    try {
      ({ recipients: channels, households } = await this.docEmailService.getMailingRecipients(
        this.appStore.tenantId(), persons.map((p) => p.personKey), groupKey || undefined));
    } catch (err) {
      console.error('EmailComposerModal.loadVersand: getMailingRecipients failed', err);
      this.versandFailed.set(true);
    }
    const base = buildVersandRows(persons, channels, this.activeChannels());
    this.baseRows = base.rows;
    this.baseDeliveries = base.deliveries;
    // a newsletter send is never combined per household (spec 1.169 §6.4): every subscriber gets their own mail
    this.households = this.newsletter() ? [] : households;
    this.hasHouseholds.set(this.households.length > 0);
    this.appliedAnswers = this.initialAnswers = this.hasEvents();
    const { rows, deliveries } = applyHouseholds(base.rows, base.deliveries, households, this.split(), { hasAnswers: this.appliedAnswers, newsletter: this.newsletter() });
    this.versandRows.set(rows);
    this.initialRows = rows;
    this.initialDeliveries = deliveries;
    this.applyDeliveries(deliveries);
    this.versandLoaded.set(true);
  }

  private tenantPostOptions(): PostOptions {
    const cfg = this.appStore.appConfig();
    return {
      deliveryProduct: cfg.postDeliveryProduct ?? DEFAULT_POST_OPTIONS.deliveryProduct,
      printSpectrum: cfg.postPrintSpectrum ?? DEFAULT_POST_OPTIONS.printSpectrum,
      printMode: cfg.postPrintMode ?? DEFAULT_POST_OPTIONS.printMode,
    };
  }

  /** The Versand as the server prices it: the same content and attachments as the send, plus who gets a letter. */
  private async loadQuote(postKeys: string[], options: PostOptions): Promise<void> {
    const request = this.quoteRequest;
    try {
      // the server prices the page as stored: the last typed characters first, and none may be missing
      if (this.isVersand() && !(await this.draft.flush())) {
        if (request !== this.quoteRequest) return;
        this.postQuote.set(undefined);
        this.postError.set(this.i18n.page_save_error());
        await this.showSaveError();
        return;
      }
      if (request !== this.quoteRequest) return;
      const fd = this.formData();
      const quote = await this.docEmailService.quoteMailingLetters({
        tenantId: this.appStore.tenantId(),
        // a newsletter's letters end with the unsubscribe block: the server counts its pages only with the group
        ...(this.groupKey() ? { groupKey: this.groupKey() } : {}),
        subject: fd.subject,
        ...(this.isVersand() ? { pageKey: this.draft.pageKey() } : { body: fd.body }),
        ...(this.storagePath() ? { storagePath: this.storagePath(), filename: this.filename() } : {}),
        extraAttachments: this.extraAttachments(),
        ...(this.hasEvents() ? { caleventKeys: this.caleventKeys() } : {}),
        ...(this.showQrOption() && this.letterQrCodes() ? { letterQrCodes: true } : {}),
        postKeys, options,
      });
      if (request !== this.quoteRequest) return;
      this.postError.set(undefined);
      if (!quote.pingenAvailable) {
        // spec 1.150 §10: no prepaid credit for the tenant, or the sender may not send by post: only the download
        this.postQuote.set(undefined);
        this.pingenAvailable.set(false);
        this.postMode.set('download');
        return;
      }
      this.postQuote.set(quote);
    } catch (err) {
      if (request !== this.quoteRequest) return;
      this.postQuote.set(undefined);
      if (isLetterPictureRefusal(err)) {
        // a picture the letters cannot take: said in words, and Post stays possible once the picture is fixed (not «Pingen unavailable»)
        this.postError.set(this.i18n.page_refused_letter_picture());
      } else if (callableError(err).code === 'unavailable') {
        // the tenant's credit is not set up: only the free download is left
        this.pingenAvailable.set(false);
        this.postMode.set('download');
        this.postError.set(undefined);
      } else {
        // a refused mail page (no content, already sent, gone) is said in words; anything else is a generic failure
        const refusal = mailPageRefusalKey(err);
        if (!refusal) console.error('EmailComposerModal.loadQuote: quoteMailingLetters failed', err);
        this.postError.set(refusal ? this.i18n[refusal]() : this.i18n.post_error());
        // a refused block is selected for the editor (not while the editor is shown: a price must not move the selection there)
        this.openRefusedBlock(err, false);
      }
    } finally {
      if (request === this.quoteRequest) this.postLoading.set(false);
    }
  }

  /** Asks for the price again right now (after the server refused the one the sender had accepted). */
  private requote(): void {
    const keys = this.postKeys();
    this.quoteRequest++;
    this.postAccepted.set(false);
    if (keys.length === 0 || this.postNeedsSubject()) return;
    this.postLoading.set(true);
    void this.loadQuote(keys, this.postOptions());
  }

  protected onPostOptionsChange(options: PostOptions): void {
    this.isDirty.set(true);
    this.postPriceChanged.set(false);
    this.postOptions.set(options);
  }

  protected onPostModeChange(mode: PostMode): void {
    if (mode === 'pingen' && !this.pingenAvailable()) return;
    this.isDirty.set(true);
    this.postPriceChanged.set(false);
    this.postMode.set(mode);
  }

  protected onPostAcceptedChange(accepted: boolean): void {
    this.postPriceChanged.set(false);
    this.postAccepted.set(accepted);
  }

  /** «Als Vorgabe speichern» (administrators only; the server checks it again). */
  protected async saveDefaults(options: PostOptions): Promise<void> {
    try {
      await this.docEmailService.setPostDefaults(this.appStore.tenantId(), options);
      await this.showToast(this.i18n.post_defaults_saved(), 'success');
    } catch (e) {
      console.warn('EmailComposerModal: could not save the post defaults', e);
      await this.showToast(this.i18n.post_defaults_failed(), 'danger');
    }
  }

  /** The top-up screen is for administrators; the composer closes first so the sender lands on it. */
  protected async topUp(): Promise<void> {
    // «Zurück» on the close question stays here
    if (!(await dismissOverlay(this.modalController, null, 'cancel'))) return;
    await this.router.navigateByUrl('/billing');
  }

  /** The ticks decide the Bcc: set both together, so the email part never disagrees with the table. */
  private applyDeliveries(deliveries: VersandDeliveries): void {
    this.deliveries.set(deliveries);
    const bcc = versandBcc(this.versandRows(), deliveries).join(', ');
    this.formData.update((vm) => ({ ...vm, bcc }));
  }

  protected onDeliveryToggle(row: VersandRow, channel: DeliveryChannel): void {
    const next = toggleDelivery(this.deliveries(), row, channel, this.activeChannels());
    if (next === this.deliveries()) return;
    this.isDirty.set(true);
    this.applyDeliveries(next);
  }

  /**
   * «einzeln zustellen» (spec 1.168 §6.2): the household row goes, its members get their own ticks back; every
   * other row keeps the ticks the sender set. The household itself stays as it is.
   */
  protected onSplitHousehold(householdKey: string): void {
    if (this.split().has(householdKey)) return;
    const split = new Set(this.split()).add(householdKey);
    this.split.set(split);
    const household = this.households.find((h) => h.okey === householdKey);
    const members = new Set(household?.memberKeys ?? []);
    const { rows, deliveries } = applyHouseholds(this.baseRows, this.baseDeliveries, this.households, split, { hasAnswers: this.appliedAnswers, newsletter: this.newsletter() });
    const current = this.deliveries();
    let next: VersandDeliveries = {};
    for (const row of rows) {
      const key = row.personKey;
      next[key] = members.has(key) || !(key in current) ? deliveries[key] ?? [] : current[key];
    }
    if (this.emailOnly()) {
      next = emailOnlyDeliveries(next, true);
      // the ticks that come back when «Versand nur via E-Mail» is switched off: per member, no household row
      const before: VersandDeliveries = { ...this.ticksBeforeEmailOnly };
      delete before[householdRecipientKey(householdKey)];
      for (const key of members) if (key in deliveries) before[key] = deliveries[key];
      this.ticksBeforeEmailOnly = before;
    }
    this.isDirty.set(true);
    this.versandRows.set(rows);
    this.applyDeliveries(next);
  }

  /**
   * Events chosen or removed: the households are combined again (no events) or taken apart (events). The rows and
   * ticks of household members and household rows come from the server's answer again; every other row keeps the
   * ticks the sender set.
   */
  private reapplyHouseholds(hasAnswers: boolean): void {
    this.appliedAnswers = hasAnswers;
    if (this.households.length === 0) return;
    const { rows, deliveries } = applyHouseholds(this.baseRows, this.baseDeliveries, this.households, this.split(), { hasAnswers, newsletter: this.newsletter() });
    const touched = new Set(this.households.flatMap((h) => [...h.memberKeys, householdRecipientKey(h.okey)]));
    const current = this.deliveries();
    let next: VersandDeliveries = {};
    for (const row of rows) {
      const key = row.personKey;
      next[key] = touched.has(key) || !(key in current) ? deliveries[key] ?? [] : current[key];
    }
    if (this.emailOnly()) {
      next = emailOnlyDeliveries(next, true);
      const before: VersandDeliveries = { ...this.ticksBeforeEmailOnly };
      for (const key of touched) delete before[key];
      for (const key of touched) if (key in deliveries) before[key] = deliveries[key];
      this.ticksBeforeEmailOnly = before;
    }
    this.versandRows.set(rows);
    this.applyDeliveries(next);
  }

  protected onEmailOnlyChange(emailOnly: boolean): void {
    if (emailOnly === this.emailOnly()) return;
    if (emailOnly) this.ticksBeforeEmailOnly = this.deliveries();
    this.isDirty.set(true);
    this.emailOnly.set(emailOnly);
    this.applyDeliveries(emailOnlyDeliveries(this.deliveries(), emailOnly, this.ticksBeforeEmailOnly));
  }

  protected onDashboardChange(show: boolean): void {
    if (show === this.showOnDashboard()) return;
    this.isDirty.set(true);
    this.showOnDashboard.set(show);
  }

  protected onQrCodesChange(qrCodes: boolean): void {
    if (qrCodes === this.letterQrCodes()) return;
    this.isDirty.set(true);
    this.letterQrCodes.set(qrCodes);
  }

  protected async showInfo(): Promise<void> {
    const modal = await this.modalController.create({
      component: VersandInfoModal,
      componentProps: { i18n: this.i18n },
    });
    await modal.present();
  }

  /**
   * Default sender/recipient: the tenant's configured mail address (`mailFrom`), falling back to
   * `app@<verified sending domain>`. The caller's `to` always wins when it supplies one.
   */
  private defaultAddress(): string {
    const cfg = this.appStore.appConfig();
    const configured = (cfg.mailFrom ?? '').trim();
    if (configured.length > 0) return configured;
    const domain = cfg.emailDomain || cfg.appDomain || '';
    return domain ? `app@${domain}` : '';
  }

  private initialLayout(): EmailLayoutChoice {
    const wanted = this.layoutDefault();
    return this.layoutChoices().includes(wanted) ? wanted : 'standard';
  }

  private buildInitial(): EmailComposerFormModel {
    const fallback = this.defaultAddress();
    const prefix = untracked(() => this.i18n.subject_prefix());
    return {
      // a caller-sent mail (invoice) never defaults to the club's own address: an empty `to` stays empty
      to: this.to() || (this.sendHandler() ? '' : fallback),
      from: this.fromDefault() || fallback,
      cc: this.cc(),
      // untracked: the rows land after the server answers, and a tracked read would reset the whole form
      bcc: this.isVersand() ? untracked(() => versandBcc(this.versandRows(), this.initialDeliveries)).join(', ') : this.bcc(),
      subject: this.subjectDefault() || this.initialSubject(prefix),
      body: this.bodyDefault() || '<p></p>',
      layout: untracked(() => this.initialLayout()),
    };
  }

  /** Without an attached document there is nothing to derive a subject from — leave it empty. */
  private initialSubject(prefix: string): string {
    const filename = this.filename();
    if (filename.length === 0) return '';
    return prefix ? `${prefix} ${filename}` : filename;
  }

  protected onPreviewWidth(value: unknown): void {
    if (value === 'mobile' || value === 'desktop') this.previewWidth.set(value);
  }

  /** The head and the foot of the template for the editor, while there is a rendering of it; else the editor draws its strips. */
  private setLayoutFrame(ref: ComponentRef<unknown>): void {
    ref.setInput('mailWidth', this.mailWidth());
    const shown = !!this.layoutFrameHtml();
    ref.setInput('layoutTop', shown ? this.mailTop() : undefined);
    ref.setInput('layoutFoot', shown ? this.mailFoot() : undefined);
  }

  /**
   * The template rendered by the server around `MAIL_LAYOUT_SLOT_BODY`, the renderer that sends: what the editor shows above and below
   * the blocks. Only the latest request writes. A failure leaves the strips: the mail can still be written and sent.
   */
  private async loadLayoutFrame(layout: EmailLayoutChoice): Promise<void> {
    const request = ++this.layoutFrameRequest;
    try {
      const rendered = await this.docEmailService.renderPreview({ body: MAIL_LAYOUT_SLOT_BODY, layout, attachmentName: '' });
      if (this.destroyed || request !== this.layoutFrameRequest) return;
      this.layoutFrameHtml.set(withLayoutSlot(rendered.html));
    } catch (err) {
      if (this.destroyed || request !== this.layoutFrameRequest) return;
      console.warn(`EmailComposerModal.loadLayoutFrame(${layout}) failed`, err);
      this.layoutFrameHtml.set(undefined);
    }
  }

  private async loadThumbnail(layout: EmailLayoutChoice, sample: string): Promise<void> {
    let html: SafeHtml | '' = '';
    try {
      const rendered = await this.docEmailService.renderPreview({ body: `<p>${sample}</p>`.repeat(3), layout, attachmentName: '' });
      html = this.sanitizer.bypassSecurityTrustHtml(rendered.html);
    } catch (err) {
      console.warn(`EmailComposerModal.loadThumbnail(${layout}) failed`, err);
    }
    if (!this.destroyed) this.layoutThumbnails.update((map) => ({ ...map, [layout]: html }));
  }

  /**
   * Ask the server for the rendered mail. The user may switch layout or segment while a request runs, so
   * only the latest request may write its result: an older response is dropped.
   */
  private async loadPreview(
    body: string, layout: EmailLayoutChoice, attachmentName: string, events: VersandEvent[], page: { groupKey: string; webVersion: boolean; greeting?: string },
  ): Promise<void> {
    const request = ++this.previewRequest;
    this.previewLoading.set(true);
    this.previewFailed.set(false);
    this.previewRefusal.set(undefined);
    try {
      // a Versand's page is rendered from Firestore: the last typed characters first, and none may be missing
      if (this.isVersand() && !(await this.draft.flush())) {
        if (request !== this.previewRequest) return;
        this.previewHtml.set('');
        this.previewRaw.set('');
        this.previewFailed.set(true);
        await this.showSaveError();
        return;
      }
      if (request !== this.previewRequest) return;
      // a Versand's preview also shows the unsubscribe line of a newsletter and «Im Browser ansehen», as inactive samples (spec 1.176 §8.4)
      const rendered = await this.docEmailService.renderPreview({
        ...(this.isVersand() ? { pageKey: this.draft.pageKey() } : { body, greeting: page.greeting, receiptYear: this.receiptYear() }), layout, attachmentName,
        ...(events.length > 0 ? { answerEvents: events.map((e) => ({ name: e.name, when: e.when })) } : {}),
        ...(this.isVersand() && page.groupKey ? { groupKey: page.groupKey } : {}),
        ...(this.isVersand() ? { webVersion: page.webVersion } : {}),
      });
      if (request !== this.previewRequest) return;
      this.previewHtml.set(this.sanitizer.bypassSecurityTrustHtml(withFrameZoomGuard(withLinksInNewTab(rendered.html))));
      this.previewRaw.set(rendered.html);
    } catch (err) {
      if (request !== this.previewRequest) return;
      // a refused mail page (no content, already sent, gone) is said in words; anything else is a generic failure
      const refusal = mailPageRefusalKey(err);
      if (!refusal) console.error('EmailComposerModal.loadPreview: renderEmailPreview failed', err);
      this.previewRefusal.set(refusal ? this.i18n[refusal]() : undefined);
      this.previewHtml.set('');
      this.previewRaw.set('');
      this.previewFailed.set(true);
      // the refused block is selected for when the sender goes to the editor; the preview stays where it is
      this.openRefusedBlock(err, false);
    } finally {
      if (request === this.previewRequest) this.previewLoading.set(false);
    }
  }

  protected onFieldChange(field: keyof EmailComposerFormModel, value: string): void {
    // pasted 'Name <a@b.ch>' / 'mailto:a@b.ch' recipients are reduced to the bare address
    if ((field === 'to' || field === 'cc' || field === 'bcc') && needsEmailNormalization(value)) {
      value = parseEmails(value).join(', ');
    }
    this.isDirty.set(true);
    this.formData.update((vm) => ({ ...vm, [field]: value }));
  }

  /** Only the offered layouts are accepted; the select can hand back nothing else, but the form is typed. */
  protected onLayoutChange(value: string): void {
    const layout = this.layoutChoices().find((choice) => choice === value);
    if (!layout || layout === this.layout()) return;
    this.isDirty.set(true);
    this.formData.update((vm) => ({ ...vm, layout }));
  }

  /** Adds typed addresses to an address field, skipping the ones it already holds. */
  protected addAddresses(field: AddressFieldKey, typed: string[]): void {
    const current = parseEmails(this.formData()[field]);
    const known = new Set(current.map((a) => a.toLowerCase()));
    const added = typed.filter((a) => !known.has(a.toLowerCase()));
    if (added.length === 0) return;
    this.onFieldChange(field, [...current, ...added].join(', '));
  }

  protected removeAddress(field: AddressFieldKey, address: string): void {
    // a Versand's Bcc follows the Zustellung: untick E-Mail there (for everybody with that address), the Bcc follows
    if (field === 'bcc' && this.isVersand()) {
      const next = untickEmailAddress(this.versandRows(), this.deliveries(), address);
      if (next === this.deliveries()) return;
      this.isDirty.set(true);
      this.applyDeliveries(next);
      return;
    }
    this.onFieldChange(field, parseEmails(this.formData()[field]).filter((a) => a !== address).join(', '));
  }

  protected reachWarningText(warning: { eventName: string; count: number }): string {
    return fill(this.i18n.events_reach_warning(), { count: warning.count, eventName: warning.eventName });
  }

  /**
   * Files only: the attachment's bytes are inlined into the mail, so a stored document cannot be
   * linked. Any file type, as the plain input; without the picker the plain input opens.
   * No `await` before either: Safari opens a file dialog only inside the tap.
   */
  protected chooseAttachment(input: HTMLInputElement): void {
    if (!this.filePicker) {
      input.click();
      return;
    }
    void this.filePicker.pickFiles({ preset: 'document', multiple: false, mimeTypes: ['*/*'] })
      .then((files) => this.addAttachment(files[0]))
      .catch((err) => console.error('EmailComposerModal.chooseAttachment: picking a file failed', err));
  }

  protected onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';                          // allow re-selecting the same file later
    this.addAttachment(file);
  }

  /** Read a user-picked file from the device and attach it inline (base64). */
  private addAttachment(file: File | undefined): void {
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) {
      void this.showParamToast(EMAIL_COMPOSER_MSG_KEYS.attachment_toolarge, {
        maxMb: Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024),
        name: file.name,
      }, 'danger');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;        // data:<type>;base64,<data>
      const contentBase64 = result.split(',')[1] ?? '';
      this.extraAttachments.update((list) => [
        ...list,
        { filename: file.name, contentBase64, contentType: file.type || 'application/octet-stream' },
      ]);
      this.isDirty.set(true);
    };
    reader.readAsDataURL(file);
  }

  protected removeAttachment(filename: string): void {
    this.extraAttachments.update((list) => list.filter((a) => a.filename !== filename));
    this.isDirty.set(true);
  }

  protected onWebVersionChange(on: boolean): void {
    if (on === this.webVersion()) return;
    this.isDirty.set(true);
    this.webVersionChoice.set(on);
  }

  /**
   * Creates the draft: one article whose first text holds the prefilled body (if any), with subject, layout and web version. With a subject
   * the first text starts selected, so the editor opens with the cursor in it (spec 1.176 §8.1). A failure is shown in the editor segment.
   */
  private async createDraft(): Promise<void> {
    if (!isBrowser(this.platformId) || this.destroyed) return;
    const uid = this.appStore.fbUser()?.uid ?? '';
    const tenantId = this.appStore.tenantId();
    const given = this.blocksDefault();
    const blocks = given.length > 0 ? given : mailBlocksFromBody(this.bodyDefault(), () => crypto.randomUUID());
    const meta = this.meta();
    try {
      const { pageKey, articleKey } = await this.mailPageService.createDraft(
        tenantId, uid, this.groupKey() || undefined, mailArticle(tenantId, blocks), meta);
      this.pageBaseline = undefined;       // the first version of the new draft is its baseline
      const selectedId = this.subject().trim().length > 0 ? firstTextId(blocks) : undefined;
      this.draft.start({ pageKey, articleKey, tenantId, blocks, meta, selectedId });
    } catch (err) {
      console.error('EmailComposerModal.createDraft: creating the draft page failed', err);
      this.draft.createFailed.set(true);
    } finally {
      this.draftResetting = false;
    }
  }

  /**
   * Loads the editor (once per opened segment; the browser keeps the chunk) and creates it in its place, with its first change detection.
   * Its inputs are set by name: this lib does not know its class. A failure leaves the draft as it is and offers «Erneut versuchen».
   */
  private async createMailEditor(): Promise<void> {
    const load = this.mailEditor();
    const context = this.mailContext();
    if (!load || !context || this.hostCreating) {
      if (!context) this.mailEditorFailed.set(true);
      return;
    }
    this.hostCreating = true;
    this.mailEditorLoading.set(true);
    try {
      const host = await load();
      const anchor = this.mailHost();
      // the segment, the draft or the composer went meanwhile: the effect creates it when its place is there again
      if (this.destroyed || !anchor || this.hostRef || !this.draft.loaded()) return;
      const ref = anchor.createComponent(host);
      this.hostRef = ref;
      ref.onDestroy(() => { if (this.hostRef === ref) this.hostRef = undefined; });
      ref.setInput('draft', this.draft);
      ref.setInput('context', context);
      ref.setInput('head', this.mailHead());
      ref.setInput('panel', this.mailPanel());
      this.setLayoutFrame(ref);
      ref.setInput('storagePath', `tenant/${this.appStore.tenantId()}/section/${this.draft.articleKey()}`);
      ref.setInput('currentUser', this.appStore.currentUser());
      ref.setInput('active', () => !this.destroyed && !this.isSending());
      ref.changeDetectorRef.detectChanges();
      // the subject takes the focus only the first time the editor opens
      this.subjectAutofocus.set(false);
      // a block the server refused while the editor was not there
      const pending = this.pendingOpen;
      this.pendingOpen = undefined;
      if (pending) (ref.instance as { open?: (id: string) => boolean }).open?.(pending);
    } catch (err) {
      console.warn('EmailComposerModal: the mail editor could not be loaded', err);
      this.hostRef?.destroy();
      if (!this.destroyed) this.mailEditorFailed.set(true);
    } finally {
      this.hostCreating = false;
      this.mailEditorLoading.set(false);
    }
  }

  protected retryMailEditor(): void {
    this.mailEditorFailed.set(false);      // the place of the editor comes back, and with it the effect that creates it
  }

  /** Enter or Tab (without Shift) in the subject goes to the first text of the mail (spec 1.176 §8.1). */
  protected onSubjectKey(event: KeyboardEvent): void {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'Enter' && event.key !== 'Tab') return;
    const host = this.hostRef?.instance as { focusFirstText?: () => boolean } | undefined;
    if (host?.focusFirstText?.()) event.preventDefault();
    else if (event.key === 'Enter') event.preventDefault();
  }

  /** The template picker with its thumbnails, in a popover at the button. */
  protected openLayouts(event: Event): void {
    this.layoutsEvent.set(event);
    this.layoutsOpen.set(true);
  }

  /**
   * A refusal that names a block (`details.blockId`, spec 1.176 §13): the block is selected and, with `show`, the editor segment opens with
   * it in sight (a text with the cursor). The editor is destroyed outside its segment: the selection is then set in the draft, and the
   * block opened once the editor is created.
   */
  private openRefusedBlock(err: unknown, show = true): void {
    const blockId = mailPageRefusalBlockId(err);
    if (!blockId || this.destroyed || !this.isVersand()) return;
    // a refusal that arrives in the background (price, preview) never moves the selection under the sender's hands in the editor
    if (!show && (this.activeSegment() === 'editor' || this.hostRef)) return;
    if (!this.draft.select(blockId) || !show) return;
    const host = this.hostRef?.instance as { open?: (id: string) => boolean } | undefined;
    if (this.activeSegment() === 'editor' && host?.open?.(blockId)) return;
    this.pendingOpen = blockId;
    this.activeSegment.set('editor');
  }

  /**
   * «Testmail senden» (spec 1.176 §8.4): the page as stored goes once to the sender's own address, read on the server. The last typed
   * characters are stored first. One at a time: a second press while it runs is ignored. A close waits for it.
   */
  protected async sendTestMail(): Promise<void> {
    // as «Senden»: not while a send runs, and not with blocks that have errors
    if (!this.isVersand() || this.testInFlight || this.isSending() || this.destroyed || !this.draft.loaded() || !this.draft.valid()) return;
    this.testRunning.set(true);
    const run = this.runTestMail();
    this.testInFlight = run;
    try {
      await run;
    } finally {
      if (this.testInFlight === run) this.testInFlight = undefined;
      this.testRunning.set(false);
    }
  }

  private async runTestMail(): Promise<void> {
    // the page the sender asked for: «Zurücksetzen», a continued draft or a close may replace it during the flush
    const pageKey = this.draft.pageKey();
    try {
      const stored = await this.draft.flush();
      if (this.destroyed || !this.draft.loaded() || this.draft.pageKey() !== pageKey) return;
      if (!stored) {
        await this.showSaveError();
        return;
      }
      const fd = this.formData();
      await this.docEmailService.sendTestMailing({
        tenantId: this.appStore.tenantId(),
        pageKey,
        ...(this.groupKey() ? { groupKey: this.groupKey() } : {}),
        subject: fd.subject, layout: fd.layout,
        ...(fd.from ? { from: fd.from } : {}),
        webVersion: this.webVersion(),
        ...(this.storagePath() ? { storagePath: this.storagePath(), filename: this.filename() } : {}),
        extraAttachments: this.extraAttachments(),
        ...(this.hasEvents() ? { caleventKeys: this.caleventKeys() } : {}),
      });
      if (!this.destroyed) await this.showToast(this.i18n.test_sent(), 'success');
    } catch (err) {
      const refusal = testMailRefusalKey(err);
      if (!refusal) console.error('EmailComposerModal.sendTestMail: sendTestMailing failed', err);
      // a refusal of a page the composer no longer works on says nothing about the current one
      if (this.destroyed || this.draft.pageKey() !== pageKey) return;
      this.openRefusedBlock(err);
      // a refusal says what to do: long enough to read it
      await this.showToast(refusal ? this.i18n[refusal]() : this.i18n.test_failed(), 'danger', 6000);
    }
  }

  /** The page is the mailing's now: neither the composer nor the draft may delete it. */
  private markSent(): void {
    this.sent = true;
    this.draft.markSent();
  }

  protected async revert(): Promise<void> {
    // «Zurücksetzen» starts an empty draft; one with content is kept or thrown away as the sender answers (spec 1.176 §8.5).
    // A test mail under way first: the server still reads this page (as a close waits for it)
    if (this.isVersand() && this.testInFlight) await this.testInFlight;
    if (this.isVersand() && this.draft.loaded() && this.draft.hasContent()) {
      const answer = await this.askClose();
      if (answer === 'back') return;
      if (answer === 'keep') {
        if (!(await this.draft.keep())) {
          await this.showToast(this.i18n.close_keep_failed(), 'danger');
          return;
        }
      }
    }
    this.isDirty.set(false);
    this.extraAttachments.set([]);
    this.formData.set(this.buildInitial());
    this.emailOnly.set(false);
    this.showOnDashboard.set(true);
    this.letterQrCodes.set(false);
    this.ticksBeforeEmailOnly = {};
    if (this.isVersand()) {
      this.webVersionChoice.set(undefined);
      this.draftResetting = true;
      // the page starts over too: a fresh draft with the prefilled body; the changed one is thrown away, unless it was kept just now
      // (then the discard leaves it)
      this.draftReady = (this.draftReady ?? Promise.resolve()).then(() => this.draft.discard()).catch((err) =>
        console.warn('EmailComposerModal: could not discard the draft page', err)).then(() => this.createDraft());
      this.split.set(new Set());
      this.versandRows.set(this.initialRows);
      this.applyDeliveries(this.initialDeliveries);
      this.appliedAnswers = this.initialAnswers;
      if (this.hasEvents() !== this.initialAnswers) this.reapplyHouseholds(this.hasEvents());
    }
    this.showForm.set(false);          // toggle to clear stale Vest state
    setTimeout(() => this.showForm.set(true), 0);
  }

  protected async cancel(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'cancel');
  }

  // ------------------------------------------------- drafts and earlier mails (spec 1.176 §8.5) -------------------------------------------------

  /**
   * The start step: while the new empty draft is created and shown, the sender's drafts and earlier mails are looked up (at most
   * `START_LOAD_MS`). With something to choose, and nothing typed yet, the picker opens above the composer; «Neu» or closing it keeps
   * the new draft. Never for a prefilled composer or one with a document.
   */
  private async offerStart(): Promise<void> {
    if (!isBrowser(this.platformId) || !startStepWanted({
      isVersand: this.isVersand(), bodyDefault: this.bodyDefault(), subjectDefault: this.subjectDefault(), storagePath: this.storagePath(), filename: this.filename(),
      hasBlocksDefault: this.blocksDefault().length > 0,
    })) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), START_LOAD_MS); });
    const choices = await Promise.race([this.loadStartChoices().catch((err) => {
      console.warn('EmailComposerModal: the start choices could not be loaded', err);
      return undefined;
    }), late]);
    clearTimeout(timer);
    if (!choices || this.destroyed || this.sent || this.isDirty() || this.isSending() || !this.draft.loaded()) return;
    if (choices.drafts.length === 0 && choices.earlier.length === 0) return;
    const picker = await this.modalController.create({
      component: MailStartModal,
      componentProps: { drafts: choices.drafts, earlier: choices.earlier, i18n: this.i18n },
      // a list filtered while typing
      cssClass: 'modal-fixed-height',
    });
    await picker.present();
    const { data } = await picker.onWillDismiss<StartPick>();
    if (!data || data.kind === 'new' || this.destroyed) return;
    await this.applyPick(data);
  }

  /** The own drafts with content and the earlier mails (`startChoices`); each draft and each page without subject is read once. */
  private async loadStartChoices(): Promise<{ drafts: StartChoice[]; earlier: StartChoice[] }> {
    const uid = this.appStore.fbUser()?.uid ?? '';
    const tenantId = this.appStore.tenantId();
    const user = this.appStore.currentUser();
    // a group or newsletter admin sees only their own pages: `mailings` are for these two roles
    const mayReadMailings = hasRole('privileged', user) || hasRole('memberAdmin', user);
    const [pages, mailings] = await Promise.all([
      this.mailPageService.ownPages(uid, tenantId),
      mayReadMailings
        ? this.mailingService.recent(tenantId).catch((err): MailingView[] => {
          console.warn('EmailComposerModal: the mailings could not be read', err);
          return [];
        })
        : Promise.resolve([] as MailingView[]),
    ]);
    // the composer's own new draft is never a choice
    await this.draftReady;
    if (this.destroyed) return { drafts: [], earlier: [] };
    const exceptKey = this.draft.pageKey();
    const known = new Map<string, StartPage>(pages.map((page) => [page.okey, { page }]));
    // closed meanwhile: no further read
    const read = async (pageKey: string, order?: string[]): Promise<MailBlock[] | undefined> => {
      if (this.destroyed) return undefined;
      try {
        return await this.mailPageService.loadBlocks(pageKey, order);
      } catch (err) {
        console.warn(`EmailComposerModal: the mail page ${pageKey} could not be read`, err);
        return undefined;
      }
    };
    await Promise.all(draftCandidates(pages, tenantId, exceptKey).map(async (page) => {
      const blocks = await read(page.okey, page.sections ?? []);
      if (blocks) known.set(page.okey, { page, hasContent: mailBlocksHaveContent(blocks), firstWords: mailBlocksFirstWords(blocks) });
    }));
    if (this.destroyed) return { drafts: [], earlier: [] };
    const choices = startChoices([...known.values()], mailings, mayReadMailings, tenantId, exceptKey);
    // an earlier mail without a subject is named by its first words
    const words = new Map<string, string>();
    await Promise.all(choicesWithoutSubject(choices.earlier).map(async (pageKey) => {
      const blocks = await read(pageKey, known.get(pageKey)?.page.sections);
      if (blocks) words.set(pageKey, mailBlocksFirstWords(blocks));
    }));
    return { drafts: choices.drafts, earlier: choices.earlier.map((choice) => ({ ...choice, firstWords: words.get(choice.pageKey) ?? choice.firstWords })) };
  }

  /**
   * Continues the chosen draft or copies the chosen mail; the new empty draft goes once the other one is there. A draft sent or deleted
   * meanwhile, or one the sender may no longer write, leaves the composer with its new empty draft and says why.
   */
  private async applyPick(choice: StartChoice): Promise<void> {
    const ctx = { tenantId: this.appStore.tenantId(), uid: this.appStore.fbUser()?.uid ?? '', groupKey: this.groupKey() || undefined };
    const run = (this.draftReady ?? Promise.resolve()).then(async () => {
      this.draftResetting = true;
      try {
        if (choice.kind === 'draft') {
          const result = await this.mailPageService.continueDraft(choice.pageKey, ctx);
          if (result.status !== 'ok') {
            const text = result.status === 'refused' ? this.i18n.start_refused() : result.status === 'failed' ? this.i18n.start_failed() : this.i18n.start_gone();
            void this.showToast(text, 'warning');
            return;
          }
          await this.useDraft(result.pageKey, result.articleKey, result.blocks, result.meta);
        } else {
          const started = await this.mailPageService.startFrom(choice.pageKey, ctx, { subject: choice.subject, layout: 'standard', webVersion: this.webVersion() });
          // the composer closed meanwhile: the copy was never seen, it goes again
          if (!(await this.useDraft(started.pageKey, started.articleKey, started.blocks, started.meta))) {
            await this.mailPageService.discardDraft(started.pageKey).catch((err) => console.warn('EmailComposerModal: could not delete the unused copy', err));
          }
        }
      } catch (err) {
        console.warn('EmailComposerModal: the chosen mail could not be opened', err);
        void this.showToast(this.i18n.start_failed(), 'warning');
      } finally {
        this.draftResetting = false;
      }
    });
    this.draftReady = run;
    this.picking = run;
    try {
      await run;
    } finally {
      if (this.picking === run) this.picking = undefined;
    }
  }

  /**
   * Works on `pageKey` from now on: the new empty draft is thrown away, subject, template and web version of the page go into the form
   * (the meta effect then finds them equal and writes nothing), and the send bar shows: the mail has content. False when the composer
   * went meanwhile: the page is not started, so that the close of the composer cannot delete it (a copy is deleted by the caller, a
   * continued draft stays the sender's).
   */
  private async useDraft(pageKey: string, articleKey: string, blocks: MailBlock[], meta: Partial<MailPageMeta>): Promise<boolean> {
    if (this.destroyed || this.sent) return false;
    try {
      await this.draft.discard();
    } catch (err) {
      // the empty draft stays behind (the nightly job reaps it); the chosen mail opens all the same
      console.warn('EmailComposerModal: could not discard the new draft', err);
    }
    if (this.destroyed) return false;
    const subject = meta.subject ?? '';
    this.formData.update((vm) => ({ ...vm, subject, layout: meta.layout ?? 'standard' }));
    this.webVersionChoice.set(meta.webVersion);
    this.pageBaseline = undefined;
    this.draft.start({
      pageKey, articleKey, tenantId: this.appStore.tenantId(), blocks, meta: this.meta(),
      ...(subject.trim() ? { selectedId: firstTextId(blocks) } : {}),
    });
    this.subjectAutofocus.set(subject.trim() === '');
    this.isDirty.set(true);
    return true;
  }

  /**
   * Whether the modal may close (close icon, back button, swipe, «Guthaben aufladen»). A send under way is awaited first; a draft with
   * content asks; without content it goes silently (the draft is deleted when the composer is destroyed).
   */
  private async mayClose(): Promise<boolean> {
    if (this.closeAnswered) return true;
    if (this.askingClose) return false;
    const state = () => ({
      isVersand: this.isVersand(), sent: this.sent, busy: this.isSending() || this.testRunning(), picking: !!this.picking,
      hasContent: this.draft.loaded() && this.draft.hasContent(),
    });
    let decision = composerCloseDecision(state());
    if (decision === 'wait') {
      // a chosen draft or copy first: until it is there the composer shows no content, and the page must not go silently
      if (this.picking) await this.picking;
      if (this.isSending()) {
        // the recipients are still being confirmed: nothing runs yet that could be awaited
        if (this.confirmingRecipients || !this.sendInFlight) {
          void this.showToast(this.i18n.close_confirming(), 'warning');
          return false;
        }
        await this.sendInFlight;
      }
      // a test mail first: its page must still be there when the server reads it
      if (this.testInFlight) await this.testInFlight;
      decision = composerCloseDecision({ ...state(), busy: false, picking: false });
    }
    if (decision === 'allow') return true;
    const answer = await this.askClose();
    if (answer === 'back') return false;
    if (answer === 'keep' && !(await this.draft.keep())) {
      await this.showToast(this.i18n.close_keep_failed(), 'danger');
      return false;
    }
    if (answer === 'discard') this.discardChosen = true;
    this.closeAnswered = true;
    return true;
  }

  /** «Entwurf behalten» / «Verwerfen» / «Zurück»; a tap beside the question is «Zurück». */
  private async askClose(): Promise<CloseAnswer> {
    if (this.askingClose) return 'back';
    this.askingClose = true;
    try {
      const alert = await this.alertController.create({
        message: this.i18n.close_message(),
        buttons: [
          { text: this.i18n.close_back(), role: 'cancel' },
          { text: this.i18n.close_discard(), role: 'discard' },
          { text: this.i18n.close_keep(), role: 'keep' },
        ],
      });
      await alert.present();
      const { role } = await alert.onDidDismiss();
      return role === 'keep' || role === 'discard' ? role : 'back';
    } finally {
      this.askingClose = false;
    }
  }

  /**
   * The recipients per delivery type: a Versand counts persons per ticked type (the E-Mail line also says how
   * many distinct addresses that is), a plain mail its To, Cc and Bcc addresses.
   */
  private recipientSummary(): { total: number; lines: string[] } {
    if (!this.isVersand()) {
      const fd = this.formData();
      const total = parseEmails(fd.to).length + parseEmails(fd.cc).length + parseEmails(fd.bcc).length;
      return { total, lines: [`${this.i18n.delivery_email()}: ${total}`] };
    }
    const deliveries = versandDeliveries(this.versandRows(), this.deliveries());
    const count = (channel: DeliveryChannel) => deliveries.filter((d) => d.channels.includes(channel)).length;
    const lines: string[] = [];
    const emails = count(DeliveryChannel.Email);
    if (emails > 0) {
      const addresses = versandBcc(this.versandRows(), this.deliveries()).length;
      lines.push(`${this.i18n.delivery_email()}: ${emails}` + (addresses !== emails ? ` (${fill(this.i18n.confirm_addresses(), { count: addresses })})` : ''));
    }
    if (count(DeliveryChannel.Chat) > 0) lines.push(`${this.i18n.delivery_chat()}: ${count(DeliveryChannel.Chat)}`);
    if (count(DeliveryChannel.Post) > 0) lines.push(`${this.i18n.delivery_post()}: ${count(DeliveryChannel.Post)}`);
    return { total: deliveries.length, lines };
  }

  /** More than CONFIRM_ABOVE recipients: ask before sending, with the counts per delivery type. True = go. */
  private async confirmRecipients(): Promise<boolean> {
    const { total, lines } = this.recipientSummary();
    if (total <= CONFIRM_ABOVE) return true;
    const alert = await this.alertController.create({
      header: this.i18n.confirm_header(),
      subHeader: fill(this.i18n.confirm_message(), { count: total }),
      message: lines.join(' · '),
      buttons: [
        { text: this.i18n.confirm_cancel(), role: 'cancel' },
        { text: this.i18n.send(), role: 'confirm' },
      ],
    });
    await alert.present();
    const { role } = await alert.onDidDismiss();
    return role === 'confirm';
  }

  protected async send(): Promise<void> {
    if (!this.canSend() || this.isSending()) return;
    // not while a test mail runs: it reads the same page (the banner stays, rule 5 of building-forms; the send waits for the sender)
    if (this.testRunning()) {
      void this.showToast(this.i18n.test_wait(), 'warning');
      return;
    }
    this.isSending.set(true);
    this.confirmingRecipients = true;
    const confirmed = await this.confirmRecipients().finally(() => { this.confirmingRecipients = false; });
    if (!confirmed) {
      this.isSending.set(false);
      return;
    }
    try {
      const fd = this.formData();
      const recipients = parseEmails(fd.to);
      const request = {
        to: recipients,
        cc: parseEmails(fd.cc),
        bcc: parseEmails(fd.bcc),
        from: fd.from,
        subject: fd.subject,
        body: fd.body,
        layout: fd.layout,
        storagePath: this.storagePath(),
        filename: this.filename(),
        attachmentName: this.attachmentName(),
        greeting: this.mailGreeting(),
        receiptYear: this.receiptYear(),
        extraAttachments: this.extraAttachments(),
      };
      // A Versand goes through `sendMailing`, which checks the sender and fans out by delivery type
      // server-side (spec 1.145 §10): the Bcc is resolved there, so the client's list is not sent.
      if (this.isVersand()) {
        const deliveries = versandDeliveries(this.versandRows(), this.deliveries());
        const mailing: SendMailingRequest = {
          tenantId: this.appStore.tenantId(),
          ...(this.groupKey() ? { groupKey: this.groupKey() } : {}),
          to: request.to, from: request.from,
          // with events or to a newsletter every person gets their own mail: no Cc, the address in «An» is the reply address
          cc: this.personalMails() ? [] : request.cc,
          // the content is the page: no `body` at all, so a server older than 1.172 (which ignores pageKey)
          // refuses the send («body is required») instead of sending an empty mail
          subject: request.subject, layout: request.layout,
          pageKey: this.draft.pageKey(), webVersion: this.webVersion(),
          ...(request.storagePath ? { storagePath: request.storagePath, filename: request.filename } : {}),
          extraAttachments: request.extraAttachments,
          deliveries,
          ...(this.hasEvents() ? { caleventKeys: this.caleventKeys() } : {}),
          ...(this.emailOnly() && this.showOnDashboard() ? { dashboard: true } : {}),
          ...(this.showQrOption() && this.letterQrCodes() ? { letterQrCodes: true } : {}),
          ...this.postPayload(),
        };
        // The server renders the page as stored: the last typed characters first. An edit that could not be
        // stored stops the send (undefined), the server would send the page without it.
        const sending = (async (): Promise<string | undefined> =>
          (await this.draft.flush()) ? this.docEmailService.sendMailing(mailing) : undefined)();
        // A close while this runs (onDestroy) waits for it: a sent page stays, an unsent draft is discarded.
        this.sendInFlight = sending.then((key) => { if (key) this.markSent(); }, () => undefined);
        const mailingKey = await sending;
        if (!mailingKey) {
          await this.showSaveError();
          this.isSending.set(false);
          return;
        }
        this.markSent();
        await this.showParamToast(EMAIL_COMPOSER_MSG_KEYS.send_mailing, {
          emails: deliveries.filter((d) => d.channels.includes(DeliveryChannel.Email)).length,
          notices: deliveries.filter((d) => d.channels.includes(DeliveryChannel.Chat)).length,
        });
        // With Post the modal stays open: the letters are built on the server and downloaded here.
        if (deliveries.some((d) => d.channels.includes(DeliveryChannel.Post))) {
          this.letters.set({ state: 'pending' });
          void this.awaitLetters(mailingKey);
          return;
        }
        await dismissOverlay(this.modalController, { sent: true }, 'confirm');
        return;
      }
      const handler = this.sendHandler();
      // A bulk send (bcc list) runs server-side: the job survives closing this modal. A single
      // mail goes straight through the callable so the provider error surfaces immediately.
      if (handler) {
        const { to, cc, bcc, from, subject, body, layout, extraAttachments } = request;
        await handler({ to, cc, bcc, from, subject, body, layout, attachmentName: request.attachmentName, extraAttachments });
      } else if (request.bcc.length > 0) {
        await this.awaitJob(await this.docEmailService.queueBulkEmail(request));
      } else {
        await this.docEmailService.sendDocumentByEmail(request);
      }

      await this.showParamToast(EMAIL_COMPOSER_MSG_KEYS.send_conf, { recipients: recipients.join(', ') });
      await dismissOverlay(this.modalController, { sent: true }, 'confirm');
    } catch (err) {
      if (this.handlePostRefusal(err)) {
        this.isSending.set(false);
        return;
      }
      // a refused mail page (no content, already sent, gone, a section without a mail form) in words, no raw code
      const refusal = mailPageRefusalKey(err);
      if (refusal) {
        this.isSending.set(false);
        this.openRefusedBlock(err);
        await this.showToast(this.i18n[refusal](), 'danger');
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      // A bulk send aborts on the first failing block — say how far it got, never claim success.
      const sent = this.progress();
      await this.showParamToast(EMAIL_COMPOSER_MSG_KEYS.send_error,
        { error: sent ? `${message} (${sent})` : message }, 'danger');
      this.isSending.set(false);
    }
  }

  /** «Per Pingen senden»: the options and the signed quote the sender accepted. Without Pingen the letters are only built for download. */
  private postPayload(): Pick<SendMailingRequest, 'post'> {
    const quote = this.postQuote();
    if (!this.anyPost() || this.postMode() !== 'pingen' || !quote) return {};
    return { post: { via: 'pingen', options: this.postOptions(), token: quote.token, issuedAt: quote.issuedAt } };
  }

  /**
   * The server's refusals that only ask the sender to look at the price again. True = handled here (no error toast).
   * `price-changed`: quote again, consent withdrawn. `insufficient-credit`: the balance moved, quote again.
   * `unavailable`: only the download is left.
   */
  private handlePostRefusal(err: unknown): boolean {
    const { code, message } = callableError(err);
    if (isLetterPictureRefusal(err)) {
      // first: an `unavailable` of a letter picture is no Pingen outage, Post stays possible once the picture is fixed
      this.postError.set(this.i18n.page_refused_letter_picture());
      void this.showToast(this.i18n.page_refused_letter_picture(), 'danger', 6000);
      return true;
    }
    if (code === 'failed-precondition' && message === 'price-changed') {
      this.postPriceChanged.set(true);
      this.requote();
      return true;
    }
    if (code === 'failed-precondition' && message === 'insufficient-credit') {
      this.requote();
      return true;
    }
    if (code === 'unavailable' && this.postMode() === 'pingen' && this.anyPost()) {
      this.pingenAvailable.set(false);
      this.postMode.set('download');
      return true;
    }
    return false;
  }

  /**
   * Asks for the letters every 3 s until they are no longer pending (at most ~9 minutes, the trigger's
   * own limit). Closing the modal stops the asking; the letters stay on the server for 7 days.
   */
  private async awaitLetters(mailingKey: string): Promise<void> {
    for (let attempt = 0; attempt < 180; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 3000));
      if (this.destroyed) return;
      try {
        const letters = await this.docEmailService.getMailingLetters(mailingKey);
        if (letters.state !== 'pending' && letters.state !== 'none') {
          this.letters.set(letters);
          return;
        }
      } catch (err) {
        console.error('EmailComposerModal.awaitLetters: getMailingLetters failed', err);
        this.letters.set({ state: 'failed' });
        return;
      }
    }
    this.letters.set({ state: 'failed' });
  }

  /** The URL is fetched before the click, so the browser opens it without a popup block. */
  protected downloadLetters(letters: MailingLetters): void {
    if (letters.url) window.open(letters.url, '_blank', 'noopener');
  }

  /**
   * Follow a queued bulk send until it is done, showing "<block>/<blocks>" in the title.
   * Closing the modal only stops the watching — the job keeps running server-side.
   */
  private async awaitJob(key: string | undefined): Promise<void> {
    if (!key) throw new Error(this.i18n.send_queue_error());
    const job = await firstValueFrom(this.docEmailService.mailJob(key).pipe(
      tap((j) => this.progress.set((j?.blocksTotal ?? 0) > 1 ? `${j?.blocksSent ?? 0}/${j?.blocksTotal}` : '')),
      filter((j) => j?.state === 'sent' || j?.state === 'failed'),
    ));
    if (job?.state === 'failed') throw new Error(job.error ?? '');
  }

  /**
   * «Die Änderung konnte nicht gespeichert werden.»: preview, price and test mail may flush together and fail together; the sender sees
   * the note once (not again within the time it is shown).
   */
  private async showSaveError(): Promise<void> {
    const now = Date.now();
    if (now - this.saveErrorShownAt < 3000) return;
    this.saveErrorShownAt = now;
    await this.showToast(this.i18n.page_save_error(), 'danger');
  }

  protected async showToast(message: string, color: string, duration = 3000): Promise<void> {
    const toast = await this.toastController.create({ message, duration, color, position: 'bottom' });
    await toast.present();
  }

  /**
   * Resolve a parameterised message key and show it as a toast. Parameterised keys must go through
   * translate(key, params) — translateAll() passes no params and would strip the placeholders.
   */
  private async showParamToast(key: string, params: Record<string, string | number>, color = 'success'): Promise<void> {
    const message = await firstValueFrom(this.i18nService.translate(key, params));
    const toast = await this.toastController.create({ message, duration: 3000, color, position: 'bottom' });
    await toast.present();
  }
}
