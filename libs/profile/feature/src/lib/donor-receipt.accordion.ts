import { Component, inject, input, signal } from '@angular/core';
import { IonAccordion, IonItem, IonLabel, ToastController } from '@ionic/angular';

import { DonorReceiptService } from '@okr/finance-booking-data-access';
import { DonorReceiptEntry, donorReceiptKey } from '@okr/finance-booking-util';
import { DONOR_RECEIPT_I18N, DonorReceiptI18n, DonorReceiptList } from '@okr/finance-booking-ui';
import { I18nService } from '@okr/shared-i18n';

/**
 * «Gönnerbestätigung» (spec 1.204): the years a donor can download a donation receipt for. The whole accordion is
 * hidden while there is nothing to download (also for donors of other books and signed-out users).
 */
@Component({
  selector: 'okr-donor-receipt-accordion',
  standalone: true,
  imports: [IonAccordion, IonItem, IonLabel, DonorReceiptList],
  template: `
    @if (entries().length > 0) {
      <ion-accordion toggle-icon-slot="start" value="donorReceipt">
        <ion-item slot="header" [color]="color()">
          <ion-label>{{ i18n.title() }}</ion-label>
        </ion-item>
        <div slot="content">
          <okr-donor-receipt-list [entries]="entries()" [busyKey]="busyKey()" [i18n]="i18n" (download)="download($event)" />
        </div>
      </ion-accordion>
    }
  `,
})
export class DonorReceiptAccordion {
  private readonly service = inject(DonorReceiptService);
  private readonly toastController = inject(ToastController);
  protected readonly i18n = inject(I18nService).translateAll(DONOR_RECEIPT_I18N) as DonorReceiptI18n;

  public readonly color = input('primary');

  protected readonly entries = signal<DonorReceiptEntry[]>([]);
  protected readonly busyKey = signal('');

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    this.entries.set(await this.service.summary());
  }

  protected async download(entry: DonorReceiptEntry): Promise<void> {
    this.busyKey.set(donorReceiptKey(entry));
    try {
      // no await before this call: the service opens the window synchronously inside the click
      const result = await this.service.download(entry);
      if (result === 'no-address') await this.toast(this.i18n.noAddress());
      else if (result === 'failed') await this.toast(this.i18n.failed());
    } finally {
      this.busyKey.set('');
    }
  }

  private async toast(message: string): Promise<void> {
    const toast = await this.toastController.create({ message, duration: 2500 });
    await toast.present();
  }
}
