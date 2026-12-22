import { Component, computed, inject, input, OnInit, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Capacitor } from '@capacitor/core';
import { IonButton, IonContent, IonIcon, IonSpinner, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { downloadFile } from '@okr/shared-util-angular';
import { AliasMintService, AliasService } from '@okr/system-alias-data-access';
import { buildModelDeepLink, buildQrSvg, qrAliasOriginal, DEFAULT_QR_CODE_SETTINGS, QR_CODE_I18N_KEYS, QrCodeI18n, qrFileName } from '@okr/instruments-qr-code-util';

import { printQrSvg, svgToPngBlob } from './qr-code-export';

/** PNG size of the deep-link download: big enough for an A4 poster, no choice needed here. */
const LINK_PNG_SIZE = 1024;

/**
 * The short-link space the codes are minted in — the same `link` space the calendar's poll links use.
 * Seeded for scs, kring and p13 (role `registered`, url targets); elsewhere the code carries the full link.
 */
export const QR_LINK_ALIAS_SPACE = 'link';

/**
 * QR code of a record's deep link (spec 3.66 «Deep links»), opened from a list ActionSheet.
 *
 * Read-only tool dialog, no form: preview, the link it encodes, download as SVG or PNG, print (browser only).
 * Error correction is fixed at «Hoch» (Q) — these codes end up on posters and labels. Anyone who needs other
 * colours or levels pastes the link into the QR-Code page.
 *
 * The code carries a SHORT LINK (`/s/link/<code>`), not the detail URL: a printed code can then be revoked,
 * counted and redirected in the alias admin without reprinting, and the shorter text gives a coarser,
 * easier-to-scan code. Minted with `resolveAlias`, which is idempotent on `aliasOriginal` — every poster of
 * the same record carries the same code. When minting fails (no `link` space for this tenant, missing role,
 * offline) the code falls back to the full link: a missing short link must never cost the QR code.
 *
 * `original` is a key any member may claim first, so a REUSED alias is checked against our own target before
 * it goes on paper (`verifiedShortLink`): an alias someone minted for `qr.group.<okey>` with a foreign url must
 * never end up in the code. `resolveAlias` refuses such a reuse itself as well; this check also covers a
 * functions deploy that is behind the app.
 */
@Component({
  selector: 'okr-qr-code-link-modal',
  standalone: true,
  imports: [Header, IonContent, IonButton, IonIcon, IonSpinner, SvgIconPipe],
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
        @if (!value()) {
          <ion-spinner name="dots" />
        } @else if (svg()) {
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
export class QrCodeLinkModal implements OnInit {
  protected readonly i18n = inject(I18nService).translateAll(QR_CODE_I18N_KEYS) as QrCodeI18n;
  private readonly sanitizer = inject(DomSanitizer);
  private readonly aliasMintService = inject(AliasMintService);
  private readonly aliasService = inject(AliasService);

  /** The full deep link of the record; the short link redirects here, and it is the fallback. */
  public readonly link = input.required<string>();
  /** Identity of the short link, e.g. `qr.group.<okey>`; '' = encode the full link, mint nothing. */
  public readonly aliasOriginal = input('');
  /** Printed under the code and used for the file name, e.g. the group's name. */
  public readonly caption = input('');

  /** The native WebViews have no reliable window.print(); there the PNG goes to the share sheet instead. */
  protected readonly canPrint = !Capacitor.isNativePlatform();
  protected readonly downloadFailed = signal(false);
  /** What the code carries: the short link once minted, else the full link; '' while minting. */
  protected readonly value = signal('');

  protected readonly svg = computed(() => {
    const result = buildQrSvg({ ...DEFAULT_QR_CODE_SETTINGS, text: this.value(), ecc: 'Q' });
    return result.status === 'ok' ? result.svg : '';
  });
  protected readonly svgHtml = computed<SafeHtml>(() => this.sanitizer.bypassSecurityTrustHtml(this.svg()));
  private readonly fileName = computed(() => qrFileName(this.caption() || this.link()));

  public ngOnInit(): void {
    void this.mintShortLink();
  }

  private async mintShortLink(): Promise<void> {
    const original = this.aliasOriginal();
    if (!original) {
      this.value.set(this.link());
      return;
    }
    const result = await this.aliasMintService.resolveAlias({
      space: QR_LINK_ALIAS_SPACE,
      original,
      targetType: 'url',
      targetUrl: this.link(),
      notes: this.caption(),
    });
    if (!result.ok) console.warn(`QrCodeLinkModal: no short link (${result.code}), using the full link`);
    this.value.set(result.ok && await this.verifiedShortLink(original, result.alias, result.created) ? result.url : this.link());
  }

  /** True when the short link really redirects to `link()`; a just-minted one carries our own target. */
  private async verifiedShortLink(original: string, alias: string, created: boolean): Promise<boolean> {
    if (created) return true;
    try {
      const existing = await firstValueFrom(this.aliasService.findByOriginal(QR_LINK_ALIAS_SPACE, original));
      const ok = existing?.alias === alias && existing.targetType === 'url' && existing.targetUrl === this.link();
      if (!ok) console.warn(`QrCodeLinkModal: short link for ${original} points elsewhere, using the full link`);
      return ok;
    } catch {
      return false;
    }
  }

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
  const link = buildModelDeepLink(target.origin, target.modelType, target.okey);
  if (!link) return;
  const modal = await modalController.create({
    component: QrCodeLinkModal,
    componentProps: { link, aliasOriginal: qrAliasOriginal(target.modelType, target.okey), caption: target.caption },
  });
  await modal.present();
  await modal.onDidDismiss();
}
