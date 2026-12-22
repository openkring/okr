import { Component, computed, inject, input, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Capacitor } from '@capacitor/core';
import { IonButton, IonContent, IonIcon, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { downloadFile } from '@okr/shared-util-angular';
import { buildModelDeepLink, buildQrSvg, DEFAULT_QR_CODE_SETTINGS, QR_CODE_I18N_KEYS, QrCodeI18n, qrFileName } from '@okr/instruments-qr-code-util';

import { printQrSvg, svgToPngBlob } from './qr-code-export';

/** PNG size of the deep-link download: big enough for an A4 poster, no choice needed here. */
const LINK_PNG_SIZE = 1024;

/**
 * QR code of a record's deep link (spec 3.66 «Deep links»), opened from a list ActionSheet.
 *
 * Read-only tool dialog, no form: preview, the link it encodes, download as SVG or PNG, print (browser only).
 * Error correction is fixed at «Hoch» (Q) — these codes end up on posters and labels. Anyone who needs other
 * colours or levels pastes the link into the QR-Code page.
 */
@Component({
  selector: 'okr-qr-code-link-modal',
  standalone: true,
  imports: [Header, IonContent, IonButton, IonIcon, SvgIconPipe],
  styles: [`
    .sheet { max-width: 480px; margin: 0 auto; padding: 24px 24px 32px; text-align: center; }
    .frame { display: flex; justify-content: center; padding: 1rem; background: #ffffff; border-radius: 8px; }
    .svg { width: 100%; max-width: 260px; }
    .svg ::ng-deep svg { width: 100%; height: auto; display: block; }
    .caption { margin: 16px 0 4px; font-size: 17px; font-weight: 600; }
    .url { margin: 0 0 12px; font-size: 13px; color: var(--ion-color-medium-shade); word-break: break-all; }
    .hint { padding: 12px 14px; background: var(--ion-color-light); border-radius: 8px; font-size: 13px; line-height: 1.5; text-align: start; }
    .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 16px; }
    .error { margin-top: 12px; color: var(--ion-color-danger); font-size: 14px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.title() }" [isModal]="true" />
    <ion-content>
      <div class="sheet">
        @if (svg()) {
          <div class="frame"><div class="svg" [innerHTML]="svgHtml()"></div></div>
          @if (caption()) { <p class="caption">{{ caption() }}</p> }
          <p class="url">{{ value() }}</p>
          <p class="hint">{{ i18n.link_hint() }}</p>
          <div class="actions">
            <ion-button fill="outline" (click)="downloadSvg()">
              <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />{{ i18n.download_svg() }}
            </ion-button>
            <ion-button fill="outline" (click)="downloadPng()">
              <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />{{ i18n.download_png() }}
            </ion-button>
            @if (canPrint) {
              <ion-button fill="outline" (click)="print()">
                <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />{{ i18n.print() }}
              </ion-button>
            }
          </div>
          @if (downloadFailed()) { <div class="error">{{ i18n.download_failed() }}</div> }
        } @else {
          <p class="hint">{{ i18n.tooLong() }}</p>
        }
      </div>
    </ion-content>
  `,
})
export class QrCodeLinkModal {
  protected readonly i18n = inject(I18nService).translateAll(QR_CODE_I18N_KEYS) as QrCodeI18n;
  private readonly sanitizer = inject(DomSanitizer);

  /** The link to encode. */
  public readonly value = input.required<string>();
  /** Printed under the code and used for the file name, e.g. the group's name. */
  public readonly caption = input('');

  /** The native WebViews have no reliable window.print(); there the PNG goes to the share sheet instead. */
  protected readonly canPrint = !Capacitor.isNativePlatform();
  protected readonly downloadFailed = signal(false);

  protected readonly svg = computed(() => {
    const result = buildQrSvg({ ...DEFAULT_QR_CODE_SETTINGS, text: this.value(), ecc: 'Q' });
    return result.status === 'ok' ? result.svg : '';
  });
  protected readonly svgHtml = computed<SafeHtml>(() => this.sanitizer.bypassSecurityTrustHtml(this.svg()));
  private readonly fileName = computed(() => qrFileName(this.caption() || this.value()));

  protected async downloadSvg(): Promise<void> {
    await this.save(new Blob([this.svg()], { type: 'image/svg+xml;charset=utf-8' }), 'svg');
  }

  protected async downloadPng(): Promise<void> {
    this.downloadFailed.set(false);
    try {
      await this.save(await svgToPngBlob(this.svg(), LINK_PNG_SIZE), 'png');
    } catch (error) {
      console.error('QrCodeLinkModal.downloadPng', error);
      this.downloadFailed.set(true);
    }
  }

  protected print(): void {
    printQrSvg(this.svg(), this.caption() || this.value(), this.fileName());
  }

  private async save(blob: Blob, extension: 'svg' | 'png'): Promise<void> {
    this.downloadFailed.set(false);
    const url = URL.createObjectURL(blob);
    try {
      await downloadFile(url, `${this.fileName()}.${extension}`);
    } catch (error) {
      console.error('QrCodeLinkModal.save', error);
      this.downloadFailed.set(true);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** What a list hands over to show the QR code of one of its records. */
export interface QrCodeModelTarget {
  /** The tenant's public origin (`publicAppOrigin`), never `window.location.origin`. */
  origin: string;
  modelType: string;
  okey: string;
  caption: string;
}

/**
 * Opens the QR code of a record's detail page. Does nothing for a model type without a detail route.
 * Callers `await import()` this lib, so the QR encoder stays out of their chunk until the action is used.
 */
export async function openQrCodeForModel(modalController: ModalController, target: QrCodeModelTarget): Promise<void> {
  const value = buildModelDeepLink(target.origin, target.modelType, target.okey);
  if (!value) return;
  const modal = await modalController.create({
    component: QrCodeLinkModal,
    componentProps: { value, caption: target.caption },
  });
  await modal.present();
  await modal.onDidDismiss();
}
