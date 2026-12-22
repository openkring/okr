import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import {
  IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonNote,
  IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonTextarea, IonTitle, IonToolbar,
} from '@ionic/angular';
import { Capacitor } from '@capacitor/core';

import { SvgIconPipe } from '@okr/shared-pipes';
import { downloadFile } from '@okr/shared-util-angular';
import { QR_ECC_LEVELS, QR_PNG_SIZES } from '@okr/instruments-qr-code-util';
import { QrEcc } from '@okr/system-alias-util';

import { printQrSvg, svgToPngBlob } from './qr-code-export';
import { QrCodeStore } from './qr-code.store';

/**
 * The QR-Code generator (spec 2.29, slice 1): type any link or text, choose error correction and
 * colours, and download the code as SVG (for print) or PNG, or print it directly. Encoding happens in
 * the browser with the in-repo encoder of `@okr/system-alias-util` — no dependency, nothing is sent
 * anywhere. Deep links from lists/detail pages and event check-in are later slices of the spec.
 *
 * The SVG is self-generated (no scripts, no external references, colours validated as `#rrggbb`), so
 * `bypassSecurityTrustHtml` is acceptable here, as in `AliasQr`.
 */
@Component({
  selector: 'okr-qr-code-page',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [QrCodeStore],
  imports: [
    IonHeader, IonToolbar, IonButtons, IonMenuButton, IonTitle, IonContent, IonList, IonItem, IonLabel, IonNote,
    IonTextarea, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, IonButton, IonIcon, SvgIconPipe,
  ],
  styles: [`
    .layout { display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; max-width: 1000px; margin: 0 auto; padding: 1rem; }
    @media (min-width: 768px) { .layout { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); align-items: start; } }
    .hint { display: block; padding: 0.25rem 1rem 0.75rem; font-size: 0.85rem; }
    ion-segment { margin: 0.25rem 0; }
    input[type=color] { width: 3rem; height: 2rem; border: 1px solid var(--ion-color-medium); border-radius: 4px; padding: 0; background: none; cursor: pointer; }
    .preview { display: flex; flex-direction: column; align-items: center; gap: 0.75rem; }
    .frame { width: 100%; max-width: 360px; aspect-ratio: 1; display: flex; align-items: center; justify-content: center;
      border: 1px solid var(--ion-color-light-shade); border-radius: 8px; overflow: hidden; }
    .svg { width: 100%; height: 100%; }
    .svg ::ng-deep svg { width: 100%; height: 100%; display: block; }
    .placeholder { padding: 1.5rem; text-align: center; color: var(--ion-color-medium); }
    .placeholder.error { color: var(--ion-color-danger); }
    .warning { color: var(--ion-color-warning-shade); font-size: 0.9rem; text-align: center; max-width: 360px; }
    .error { color: var(--ion-color-danger); font-size: 0.9rem; text-align: center; }
    .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.25rem; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ store.i18n.title() }}</ion-title>
      </ion-toolbar>
    </ion-header>

    <ion-content>
      <div class="layout">
        <ion-list lines="none">
          <ion-item>
            <ion-textarea [label]="store.i18n.text_label()" labelPlacement="stacked" [placeholder]="store.i18n.text_placeholder()"
              [autoGrow]="true" [rows]="3" [autofocus]="true" [value]="store.text()" (ionInput)="store.setText($event.detail.value ?? '')" />
            @if (store.text()) {
              <ion-button slot="end" fill="clear" [title]="store.i18n.text_clear()" (click)="store.setText('')">
                <ion-icon slot="icon-only" src="{{ 'cancel' | svgIcon }}" />
              </ion-button>
            }
          </ion-item>

          <ion-item>
            <ion-label position="stacked">{{ store.i18n.ecc_label() }}</ion-label>
            <ion-segment [value]="store.ecc()" (ionChange)="onEcc($event.detail.value)">
              @for (level of eccLevels; track level) {
                <ion-segment-button [value]="level"><ion-label>{{ eccLabel(level) }}</ion-label></ion-segment-button>
              }
            </ion-segment>
          </ion-item>
          <ion-note class="hint">{{ store.i18n.ecc_hint() }}</ion-note>

          <ion-item>
            <ion-label>{{ store.i18n.color_dark() }}</ion-label>
            <input slot="end" type="color" [value]="store.dark()" [attr.aria-label]="store.i18n.color_dark()" (input)="onColor('dark', $event)" />
          </ion-item>
          <ion-item>
            <ion-label>{{ store.i18n.color_light() }}</ion-label>
            <input slot="end" type="color" [value]="store.light()" [attr.aria-label]="store.i18n.color_light()" (input)="onColor('light', $event)" />
          </ion-item>
          @if (colorsChanged()) {
            <ion-item>
              <ion-button fill="clear" size="small" (click)="store.resetColors()">{{ store.i18n.color_reset() }}</ion-button>
            </ion-item>
          }

          <ion-item>
            <ion-select [label]="store.i18n.png_size()" interface="popover" [value]="store.pngSize()" (ionChange)="store.setPngSize($event.detail.value)">
              @for (size of pngSizes; track size) {
                <ion-select-option [value]="size">{{ size }} × {{ size }} px</ion-select-option>
              }
            </ion-select>
          </ion-item>
        </ion-list>

        <div class="preview">
          @let result = store.result();
          <div class="frame" [style.background]="result.status === 'ok' ? store.light() : 'transparent'">
            @switch (result.status) {
              @case ('ok') { <div class="svg" [innerHTML]="svgHtml()"></div> }
              @case ('tooLong') { <div class="placeholder error">{{ store.i18n.tooLong() }}</div> }
              @default { <div class="placeholder">{{ store.i18n.empty() }}</div> }
            }
          </div>

          @if (result.status === 'ok') {
            @switch (store.colorCheck()) {
              @case ('lowContrast') { <div class="warning">{{ store.i18n.color_lowContrast() }}</div> }
              @case ('inverted') { <div class="warning">{{ store.i18n.color_inverted() }}</div> }
            }
            <div class="actions">
              <ion-button fill="outline" (click)="downloadSvg()">
                <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />{{ store.i18n.download_svg() }}
              </ion-button>
              <ion-button fill="outline" (click)="downloadPng()">
                <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />{{ store.i18n.download_png() }}
              </ion-button>
              @if (canPrint) {
                <ion-button fill="outline" (click)="print()">
                  <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />{{ store.i18n.print() }}
                </ion-button>
              }
            </div>
            @if (downloadFailed()) { <div class="error">{{ store.i18n.download_failed() }}</div> }
          }
        </div>
      </div>
    </ion-content>
  `,
})
export class QrCodePage {
  protected readonly store = inject(QrCodeStore);
  private readonly sanitizer = inject(DomSanitizer);

  protected readonly eccLevels = QR_ECC_LEVELS;
  protected readonly pngSizes = QR_PNG_SIZES;
  /** The native WebViews have no reliable window.print(); there the PNG goes to the share sheet instead. */
  protected readonly canPrint = !Capacitor.isNativePlatform();
  protected readonly downloadFailed = signal(false);

  private readonly svg = computed(() => {
    const r = this.store.result();
    return r.status === 'ok' ? r.svg : '';
  });
  protected readonly svgHtml = computed<SafeHtml>(() => this.sanitizer.bypassSecurityTrustHtml(this.svg()));
  protected readonly colorsChanged = computed(() => this.store.dark() !== '#000000' || this.store.light() !== '#ffffff');

  protected eccLabel(level: QrEcc): string {
    return this.store.i18n[`ecc_${level}`]();
  }

  protected onEcc(value: unknown): void {
    if (QR_ECC_LEVELS.includes(value as QrEcc)) this.store.setEcc(value as QrEcc);
  }

  protected onColor(which: 'dark' | 'light', event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    if (which === 'dark') this.store.setDark(value);
    else this.store.setLight(value);
  }

  protected async downloadSvg(): Promise<void> {
    await this.save(new Blob([this.svg()], { type: 'image/svg+xml;charset=utf-8' }), 'svg');
  }

  protected async downloadPng(): Promise<void> {
    this.downloadFailed.set(false);
    try {
      await this.save(await svgToPngBlob(this.svg(), this.store.pngSize()), 'png');
    } catch (error) {
      console.error('QrCodePage.downloadPng', error);
      this.downloadFailed.set(true);
    }
  }

  protected print(): void {
    printQrSvg(this.svg(), this.store.text(), this.store.fileName());
  }

  private async save(blob: Blob, extension: 'svg' | 'png'): Promise<void> {
    this.downloadFailed.set(false);
    const url = URL.createObjectURL(blob);
    try {
      await downloadFile(url, `${this.store.fileName()}.${extension}`);
    } catch (error) {
      console.error('QrCodePage.save', error);
      this.downloadFailed.set(true);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}
