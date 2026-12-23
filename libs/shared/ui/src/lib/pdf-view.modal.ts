import { Component, effect, inject, input, signal } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Browser } from '@capacitor/browser';
import { IonButton, IonContent, IonIcon, IonNote, IonSpinner, ModalController, ToastController } from '@ionic/angular';
import type { SafeResourceUrl } from '@angular/platform-browser';

import { SvgIconPipe } from '@okr/shared-pipes';
import { downloadToBrowser } from '@okr/shared-util-angular';
import { ENV, STORAGE } from '@okr/shared-config';
import { isOwnStorageUrl, isSafeLinkTarget } from '@okr/shared-util-core';

import { Header } from './header';

/**
 * Shows one PDF inside the app (spec 1.189: a tap on a file in the file browser). The browser's own PDF
 * viewer renders it in a frame; «Im Browser öffnen» and «Herunterladen» are buttons in the content. On iOS
 * a framed PDF shows its first page only — «Im Browser öffnen» is the way to the rest there.
 *
 * Framed only when both hold: the file lies in the app's own Storage bucket (`isOwnStorageUrl`; `frame-src` in
 * firebase.json allows the Storage hosts), AND Storage itself serves it as `application/pdf` (`getMetadata`) —
 * a member's upload named `x.pdf` with an HTML content type would otherwise render as a page inside the app.
 * Anything else shows a note and the two buttons. No `sandbox` attribute: Chrome refuses to render a PDF in a
 * sandboxed frame (checked 2026-12-01). The frame is cross-origin to the app, so it cannot reach the app's data;
 * `referrerpolicy` keeps the app's route out of Storage's logs.
 */
@Component({
  selector: 'okr-pdf-view-modal',
  standalone: true,
  imports: [Header, IonContent, IonButton, IonIcon, IonNote, IonSpinner, SvgIconPipe],
  styles: [`
    ion-content::part(scroll) { display: flex; flex-direction: column; }
    .actions { display: flex; justify-content: flex-end; gap: 4px; padding: 4px 8px; }
    .frame { flex: 1 1 auto; width: 100%; min-height: 60vh; border: 0; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    <ion-content>
      <div class="actions">
        <ion-button fill="clear" size="small" (click)="openInBrowser()">
          <ion-icon slot="start" src="{{ 'open' | svgIcon }}" />
          {{ openLabel() }}
        </ion-button>
        <ion-button fill="clear" size="small" (click)="download()">
          <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />
          {{ downloadLabel() }}
        </ion-button>
      </div>
      @if (safeUrl(); as src) {
        <iframe class="frame" [src]="src" [title]="title()" referrerpolicy="no-referrer"></iframe>
      } @else if (checked()) {
        <ion-note class="ion-padding">{{ notFramedLabel() }}</ion-note>
      } @else {
        <ion-spinner name="dots" class="ion-padding" />
      }
    </ion-content>
  `,
})
export class PdfViewModal {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly toastController = inject(ToastController);
  protected readonly modalController = inject(ModalController);
  private readonly bucket = inject(ENV).firebase.storageBucket;
  private readonly storage = inject(STORAGE);

  public readonly url = input('');
  public readonly title = input('');
  public readonly openLabel = input('');
  public readonly downloadLabel = input('');
  /** shown instead of the frame when the file is not a PDF of the own bucket */
  public readonly notFramedLabel = input('');

  protected readonly safeUrl = signal<SafeResourceUrl | null>(null);
  /** the content-type check is done (framed or not) */
  protected readonly checked = signal(false);

  constructor() {
    effect(() => {
      const url = this.url();
      this.safeUrl.set(null);
      this.checked.set(false);
      void this.check(url);
    });
  }

  /** frame only a file of the own bucket that Storage serves as application/pdf */
  private async check(url: string): Promise<void> {
    let isPdf = false;
    if (isOwnStorageUrl(url, this.bucket)) {
      try {
        const { getMetadata, ref } = await import('firebase/storage');
        const storage = await this.storage();
        const meta = await getMetadata(ref(storage, url));
        isPdf = (meta.contentType ?? '').split(';')[0].trim().toLowerCase() === 'application/pdf';
      } catch {
        isPdf = false; // unreadable metadata: never frame
      }
    }
    if (url !== this.url()) return; // a newer url is being checked
    this.safeUrl.set(isPdf ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null);
    this.checked.set(true);
  }

  protected async openInBrowser(): Promise<void> {
    if (isSafeLinkTarget(this.url())) await Browser.open({ url: this.url(), windowName: '_blank' });
  }

  protected async download(): Promise<void> {
    if (isSafeLinkTarget(this.url())) await downloadToBrowser(this.toastController, this.url());
  }
}

/** Opens a PDF in the in-app viewer (`PdfViewModal`). */
export async function showPdfView(
  modalController: ModalController,
  url: string,
  labels: { title: string; open: string; download: string; notFramed?: string }
): Promise<void> {
  const modal = await modalController.create({
    component: PdfViewModal,
    cssClass: ['modal-wide', 'modal-fixed-height'],
    componentProps: { url, title: labels.title, openLabel: labels.open, downloadLabel: labels.download, notFramedLabel: labels.notFramed ?? '' },
  });
  await modal.present();
  await modal.onWillDismiss();
}
