import { Component, input, output, Signal } from '@angular/core';
import { IonButton, IonItem, IonLabel, IonList, IonSpinner } from '@ionic/angular';

import { DonorReceiptEntry, donorReceiptKey, formatChf } from '@okr/finance-booking-util';

const PFX = '@finance/booking/feature.';

/** Keys of the donor-receipt block; resolve with `I18nService.translateAll` and pass as `[i18n]`. */
export const DONOR_RECEIPT_I18N = {
  title:       PFX + 'donorReceipt.title',
  explanation: PFX + 'donorReceipt.explanation',
  provisional: PFX + 'donorReceipt.provisional',
  download:    PFX + 'donorReceipt.download',
  noAddress:   PFX + 'donorReceipt.noAddress',
  failed:      PFX + 'donorReceipt.failed',
} satisfies Record<string, string>;

export type DonorReceiptI18n = { [K in keyof typeof DONOR_RECEIPT_I18N]: Signal<string> };

/**
 * Dumb list of the donor's receipt years (spec 1.210): the explanation, then one row per year
 * «‹year› · CHF ‹total›» with a download button. The host loads the entries via
 * DonorReceiptService, tracks the busy entry and shows the title and any error toast.
 */
@Component({
  selector: 'okr-donor-receipt-list',
  standalone: true,
  imports: [IonList, IonItem, IonLabel, IonButton, IonSpinner],
  template: `
    <ion-list lines="none">
      <ion-item>
        <ion-label class="ion-text-wrap">{{ i18n().explanation() }}</ion-label>
      </ion-item>
      @for (entry of entries(); track key(entry)) {
        <ion-item>
          <ion-label>{{ entry.year }} · CHF {{ amount(entry) }}</ion-label>
          <ion-button slot="end" fill="outline" [disabled]="busyKey() !== ''" (click)="download.emit(entry)">
            @if (busyKey() === key(entry)) {
              <ion-spinner name="dots" />
            } @else {
              {{ entry.provisional ? i18n().provisional() : i18n().download() }}
            }
          </ion-button>
        </ion-item>
      }
    </ion-list>
  `,
})
export class DonorReceiptList {
  public readonly entries = input.required<DonorReceiptEntry[]>();
  /** '<actionId>.<year>' of the entry being downloaded, or ''. */
  public readonly busyKey = input<string>('');
  public readonly i18n = input.required<DonorReceiptI18n>();

  public readonly download = output<DonorReceiptEntry>();

  protected key(entry: DonorReceiptEntry): string {
    return donorReceiptKey(entry);
  }

  protected amount(entry: DonorReceiptEntry): string {
    return formatChf(entry.totalRappen);
  }
}
