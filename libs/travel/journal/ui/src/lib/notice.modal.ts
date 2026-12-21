import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { IonButton, IonCard, IonCardContent, IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { JOURNAL_I18N_KEYS, JournalI18n, NoticeFormModel, NoticeToSend } from '@okr/travel-journal-util';

import { NoticeForm } from './notice.form';

/** A photo chosen as the notice banner: its image key and a local thumbnail url. */
export interface NoticeBannerChoice { key: string; thumbUrl: string }

/**
 * Compose the message to the guests (plan 8). The proposal can be sent as it is, so the confirmation banner
 * («Senden») shows from the start; dismisses with the {@link NoticeToSend} and role 'confirm'. Under the form (1.234):
 * the banner — the layout's own unless the author picks a photo (`pickBanner`, the server crops it from the middle) —
 * and «Vorschau zeigen», which renders the mail on the server (`renderPreview`) into a sandboxed frame.
 */
@Component({
  selector: 'okr-notice-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, NoticeForm, IonContent, IonCard, IonCardContent, IonButton],
  styles: [`
    .banner { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    .banner .label { flex: 1 0 100%; font-weight: 600; }
    .banner .thumb { width: 150px; aspect-ratio: 600 / 203; object-fit: cover; border-radius: 4px; background: var(--ion-color-light); }
    .banner .default { color: var(--ion-color-medium); }
    .preview-title { margin: 16px 16px 4px; font-weight: 600; }
    iframe { display: block; width: calc(100% - 32px); margin: 0 16px 16px; height: 640px; border: 1px solid var(--ion-color-light-shade); border-radius: 4px; background: #fff; }
    @media (width <= 600px) { ion-card { margin: 5px; } iframe { width: calc(100% - 10px); margin: 0 5px 5px; } }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.notice_title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-notice-form [formData]="formData()" (formDataChange)="formData.set($event)" [i18n]="i18n" [recipients]="recipients()"
        [showForm]="showForm()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      <ion-card>
        <ion-card-content>
          <div class="banner">
            <span class="label">{{ i18n.notice_banner_label() }}</span>
            @if (banner(); as b) {
              <img class="thumb" [src]="b.thumbUrl" alt="" />
            } @else {
              <span class="default">{{ i18n.notice_banner_default() }}</span>
            }
            @if (pickBanner()) {
              <ion-button fill="outline" size="small" (click)="chooseBanner()">{{ i18n.notice_banner_choose() }}</ion-button>
            }
            @if (banner()) {
              <ion-button fill="clear" size="small" (click)="banner.set(undefined)">{{ i18n.notice_banner_reset() }}</ion-button>
            }
          </div>
          @if (renderPreview()) {
            <ion-button fill="outline" size="small" [disabled]="previewing() || !formValid()" (click)="showPreview()">{{ i18n.notice_preview() }}</ion-button>
          }
        </ion-card-content>
      </ion-card>
      @if (preview(); as html) {
        <p class="preview-title">{{ i18n.notice_preview_title() }}</p>
        <!-- no scripts, no same origin: the mail is shown, never run -->
        <iframe sandbox="" [srcdoc]="html" [title]="i18n.notice_preview_title()"></iframe>
      }
    </ion-content>
  `,
})
export class NoticeModal {
  private readonly modalController = inject(ModalController);
  private readonly sanitizer = inject(DomSanitizer);
  // direct inject, no store: the journal pages open this modal
  protected readonly i18n = inject(I18nService).translateAll(JOURNAL_I18N_KEYS) as JournalI18n;

  /** The proposal from the server. */
  public readonly notice = input.required<NoticeFormModel>();
  public readonly recipients = input('');
  /** Lets the author pick one of the journal's photos as the banner; none = the layout's banner only. */
  public readonly pickBanner = input<(() => Promise<NoticeBannerChoice | undefined>) | undefined>(undefined);
  /** The mail's HTML as the guests get it; none = no preview. */
  public readonly renderPreview = input<((notice: NoticeToSend) => Promise<string>) | undefined>(undefined);

  // the proposal is sendable unchanged: «dirty» from the start
  protected formDirty = signal(true);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<NoticeFormModel>(() => ({ ...this.notice() }));
  protected showForm = signal(true);
  protected readonly banner = signal<NoticeBannerChoice | undefined>(undefined);
  protected readonly previewing = signal(false);
  protected readonly preview = signal<SafeHtml | undefined>(undefined);

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.notice_send() } as ChangeConfirmationI18n));

  private toSend(): NoticeToSend {
    return { ...this.formData(), bannerImageKey: this.banner()?.key ?? '' };
  }

  protected async chooseBanner(): Promise<void> {
    const choice = await this.pickBanner()?.();
    if (choice) {
      this.banner.set(choice);
      this.preview.set(undefined); // the shown preview has the old banner
    }
  }

  protected async showPreview(): Promise<void> {
    const render = this.renderPreview();
    if (!render || this.previewing()) return;
    this.previewing.set(true);
    try {
      // the server's own rendering of its own layout; the frame's sandbox keeps any script in it from running
      this.preview.set(this.sanitizer.bypassSecurityTrustHtml(await render(this.toSend())));
    } finally {
      this.previewing.set(false);
    }
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.toSend(), 'confirm');
  }

  public async cancel(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'cancel');
  }
}
