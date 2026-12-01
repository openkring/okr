import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Browser } from '@capacitor/browser';
import { IonButton, IonContent, IonIcon, ModalController, ToastController } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { downloadToBrowser } from '@okr/shared-util-angular';
import { isSafeLinkTarget } from '@okr/shared-util-core';

import { Header } from './header';

/**
 * Shows one PDF inside the app (spec 1.189: a tap on a file in the file browser). The browser's own PDF
 * viewer renders it in a frame; «Im Browser öffnen» and «Herunterladen» are buttons in the content. On iOS
 * a framed PDF shows its first page only — «Im Browser öffnen» is the way to the rest there.
 *
 * `url` must be an https Firebase Storage download URL (allowed by `frame-src` in firebase.json and in the
 * app's dev CSP); anything else is not framed.
 */
@Component({
  selector: 'okr-pdf-view-modal',
  standalone: true,
  imports: [Header, IonContent, IonButton, IonIcon, SvgIconPipe],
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
        <iframe class="frame" [src]="src" [title]="title()"></iframe>
      }
    </ion-content>
  `,
})
export class PdfViewModal {
  private readonly sanitizer = inject(DomSanitizer);
  private readonly toastController = inject(ToastController);
  protected readonly modalController = inject(ModalController);

  public readonly url = input('');
  public readonly title = input('');
  public readonly openLabel = input('');
  public readonly downloadLabel = input('');

  /** framed only for an https URL of the storage hosts the CSP allows */
  protected readonly safeUrl = computed(() => {
    const url = this.url();
    return isFramablePdfUrl(url) ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

  protected async openInBrowser(): Promise<void> {
    if (isSafeLinkTarget(this.url())) await Browser.open({ url: this.url(), windowName: '_blank' });
  }

  protected async download(): Promise<void> {
    if (isSafeLinkTarget(this.url())) await downloadToBrowser(this.toastController, this.url());
  }
}

/** Hosts whose PDFs the viewer frames — the `frame-src` storage entries of the CSP. */
const PDF_FRAME_HOSTS = ['firebasestorage.googleapis.com', 'storage.googleapis.com'];

/** May the PDF viewer frame this URL? https and one of the storage hosts the CSP allows. */
export function isFramablePdfUrl(url: string | undefined): boolean {
  try {
    const parsed = new URL(url ?? '');
    return parsed.protocol === 'https:' && PDF_FRAME_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/** Opens a PDF in the in-app viewer (`PdfViewModal`). */
export async function showPdfView(
  modalController: ModalController,
  url: string,
  labels: { title: string; open: string; download: string }
): Promise<void> {
  const modal = await modalController.create({
    component: PdfViewModal,
    cssClass: ['modal-wide', 'modal-fixed-height'],
    componentProps: { url, title: labels.title, openLabel: labels.open, downloadLabel: labels.download },
  });
  await modal.present();
  await modal.onWillDismiss();
}
