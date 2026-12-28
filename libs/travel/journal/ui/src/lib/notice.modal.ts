import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { IonButton, IonCard, IonCardContent, IonContent, IonItem, IonLabel, IonList, IonPopover, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { fill } from '@okr/shared-util-core';
import { JOURNAL_I18N_KEYS, JournalI18n, NoticeFormModel, NoticeGuest, NoticeToSend } from '@okr/travel-journal-util';

import { NoticeForm } from './notice.form';
import { NoticeGuestsModal } from './notice-guests.modal';
import { NoticeInfoModal } from './notice-info.modal';
import { NoticePreviewModal } from './notice-preview.modal';

/** A photo chosen as the notice banner: its image key and a local thumbnail url. */
export interface NoticeBannerChoice { key: string; thumbUrl: string }

/** One of the tenant's further email templates (layouts) a notice may be framed in. */
export interface NoticeLayoutChoice { key: string; name: string }

/**
 * Compose the message to the guests (plan 8). The proposal can be sent as it is, so the confirmation banner
 * («Senden») shows from the start; dismisses with the {@link NoticeToSend} and role 'confirm'. Under the form (1.234):
 * the email template — the journal's own ('') unless the author picks standard, plain or one of `layouts` — then, for
 * the journal template only, the banner (the layout's own unless the author picks a photo with `pickBanner`, which the
 * server crops from the middle), and «Vorschau zeigen», which renders the mail on the server (`renderPreview`) and shows
 * it in its own modal. The edit button before the recipients line narrows the guests (`guests`, all chosen at first). The (i) in the header explains sending and the placeholders.
 */
@Component({
  selector: 'okr-notice-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, NoticeForm, IonContent, IonCard, IonCardContent, IonButton, IonPopover, IonList, IonItem, IonLabel],
  styles: [`
    .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 12px; }
    .row .label { flex: 1 0 100%; font-weight: 600; }
    .row ion-button { margin: 0; text-transform: none; }
    .thumb { width: 150px; aspect-ratio: 600 / 203; object-fit: cover; border-radius: 4px; background: var(--ion-color-light); }
    .default { color: var(--ion-color-medium); }
    @media (width <= 600px) { ion-card { margin: 5px; } }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.notice_title() }" [isModal]="true" [infoTitle]="i18n.notice_info()" (infoClicked)="showInfo()" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-notice-form [formData]="formData()" (formDataChange)="formData.set($event)" [i18n]="i18n" [recipients]="recipients()"
        [canChooseGuests]="guests().length > 0" (chooseGuests)="chooseGuests()"
        [showForm]="showForm()" (dirty)="formDirty.set($event)" (valid)="formValid.set($event)" />
      <ion-card>
        <ion-card-content>
          <div class="row">
            <span class="label">{{ i18n.notice_layout_label() }}</span>
            <ion-button fill="outline" size="small" [attr.aria-haspopup]="'listbox'" (click)="openLayouts($event)">{{ layoutName() }}</ion-button>
          </div>
          <ion-popover [isOpen]="layoutsOpen()" [event]="layoutsEvent()" (didDismiss)="layoutsOpen.set(false)">
            <ng-template>
              <ion-list lines="none">
                @for (choice of layoutChoices(); track choice.key) {
                  <ion-item button [detail]="false" (click)="chooseLayout(choice.key)">
                    <ion-label [color]="choice.key === layout() ? 'primary' : undefined">{{ choice.name }}</ion-label>
                  </ion-item>
                }
              </ion-list>
            </ng-template>
          </ion-popover>
          @if (isJournalLayout()) {
            <div class="row">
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
          }
          @if (renderPreview()) {
            <ion-button fill="outline" size="small" [disabled]="previewing() || !formValid()" (click)="showPreview()">{{ i18n.notice_preview() }}</ion-button>
          }
        </ion-card-content>
      </ion-card>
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
  /** How many guests get an email, and how many have switched notifications off. */
  public readonly recipientCount = input(0);
  public readonly mutedCount = input(0);
  /** The guests to choose from; empty (an older server) = no choice, the notice goes to everybody. */
  public readonly guests = input<NoticeGuest[]>([]);
  /** The tenant's further email templates, after the journal's own, standard and plain. */
  public readonly layouts = input<NoticeLayoutChoice[]>([]);
  /** Lets the author pick one of the journal's photos as the banner; none = the layout's banner only. */
  public readonly pickBanner = input<(() => Promise<NoticeBannerChoice | undefined>) | undefined>(undefined);
  /** The mail's HTML as the guests get it; none = no preview. */
  public readonly renderPreview = input<((notice: NoticeToSend) => Promise<string>) | undefined>(undefined);

  // the proposal is sendable unchanged: «dirty» from the start
  protected formDirty = signal(true);
  protected formValid = signal(false);
  protected readonly formData = linkedSignal<NoticeFormModel>(() => ({ ...this.notice() }));
  protected showForm = signal(true);
  /** The chosen guests; undefined = everybody. */
  protected readonly chosenGuests = signal<string[] | undefined>(undefined);
  protected readonly recipients = computed(() => [
    fill(this.i18n.notice_recipients(), { email: this.chosenGuests()?.length ?? this.recipientCount() }),
    this.mutedCount() > 0 ? fill(this.i18n.notice_muted(), { muted: this.mutedCount() }) : '',
  ].filter((x) => x).join(' '));
  protected readonly banner = signal<NoticeBannerChoice | undefined>(undefined);
  protected readonly layout = signal('');
  protected readonly layoutsOpen = signal(false);
  protected readonly layoutsEvent = signal<Event | undefined>(undefined);
  protected readonly previewing = signal(false);

  protected readonly layoutChoices = computed<NoticeLayoutChoice[]>(() => [
    { key: '', name: this.i18n.notice_layout_journal() },
    { key: 'standard', name: this.i18n.notice_layout_standard() },
    { key: 'plain', name: this.i18n.notice_layout_plain() },
    ...this.layouts(),
  ]);
  protected readonly layoutName = computed(() => this.layoutChoices().find((c) => c.key === this.layout())?.name ?? '');
  /** Only the journal's layout has the banner a photo can replace. */
  protected readonly isJournalLayout = computed(() => this.layout() === '');

  protected showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.notice_send() } as ChangeConfirmationI18n));

  private toSend(): NoticeToSend {
    const personKeys = this.chosenGuests();
    return {
      ...this.formData(), bannerImageKey: this.isJournalLayout() ? this.banner()?.key ?? '' : '', layout: this.layout(),
      ...(personKeys ? { personKeys } : {}),
    };
  }

  protected async chooseGuests(): Promise<void> {
    const guests = this.guests();
    const modal = await this.modalController.create({
      component: NoticeGuestsModal,
      componentProps: { guests, selected: this.chosenGuests() ?? guests.map((g) => g.personKey) },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<string[]>();
    if (role !== 'confirm' || !data) return;
    this.chosenGuests.set(data.length === guests.length ? undefined : data);
  }

  protected openLayouts(event: Event): void {
    this.layoutsEvent.set(event);
    this.layoutsOpen.set(true);
  }

  protected chooseLayout(key: string): void {
    this.layout.set(key);
    this.layoutsOpen.set(false);
  }

  protected async chooseBanner(): Promise<void> {
    const choice = await this.pickBanner()?.();
    if (choice) this.banner.set(choice);
  }

  protected async showPreview(): Promise<void> {
    const render = this.renderPreview();
    if (!render || this.previewing()) return;
    this.previewing.set(true);
    try {
      // the server's own rendering of its own layout; the preview's sandboxed frame keeps any script in it from running
      const html = this.sanitizer.bypassSecurityTrustHtml(await render(this.toSend()));
      const modal = await this.modalController.create({
        component: NoticePreviewModal,
        componentProps: { html, title: this.i18n.notice_preview_title() },
        cssClass: ['modal-wide', 'modal-fixed-height'],
      });
      await modal.present();
    } finally {
      this.previewing.set(false);
    }
  }

  protected async showInfo(): Promise<void> {
    const modal = await this.modalController.create({ component: NoticeInfoModal, componentProps: { i18n: this.i18n } });
    await modal.present();
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.toSend(), 'confirm');
  }

  public async cancel(): Promise<void> {
    await dismissOverlay(this.modalController, undefined, 'cancel');
  }
}
