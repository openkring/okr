import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { IonCol, IonContent, IonGrid, IonRow, IonSpinner, ModalController } from '@ionic/angular';

import { firstValueFrom } from 'rxjs';

import { ENV, STORAGE, UPLOADED_BY_METADATA_KEY } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { UserCollection, UserModel } from '@okr/shared-models';
import { fileSizeUnit, toStoragePath } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';
import { dismissOverlay } from '@okr/shared-util-angular';

import { AvatarUser } from './avatar-user';
import { ButtonCopy } from './button-copy';
import { Header } from './header';

export interface ImageDetailRow {
  label: string;
  value: string;
  /** shows a copy button after the value */
  copyable?: boolean;
  /** shows this user's avatar and name instead of the value (the uploader) */
  user?: UserModel;
}

/**
 * Read-only detail view for an image stored in Firebase Storage.
 * Given a storage path it loads the download URL, the storage metadata
 * (mime, size, dates, md5) and the EXIF tags parsed from the file bytes
 * (via exifr). Callers may pass extra context rows (e.g. the owning section).
 */
@Component({
  selector: 'okr-image-detail-modal',
  standalone: true,
  imports: [
    Header, IonSpinner,
    IonContent, IonGrid, IonRow, IonCol,
    ButtonCopy, AvatarUser,
  ],
  styles: [`
    :host { border: 1px solid var(--ion-color-medium); border-radius: inherit; }
    ion-row { border-bottom: 1px solid var(--ion-color-light); }
    .preview { display: flex; justify-content: center; margin-bottom: 1rem; min-height: 60px; }
    .preview img { max-width: 100%; max-height: 240px; border-radius: 8px; }
    .value { word-break: break-all; display: flex; align-items: flex-start; gap: 0.5rem; }
    .value span { flex: 1; }
    .value okr-button-copy { flex: none; cursor: pointer; }
    .uploader { display: flex; align-items: center; gap: 0.5rem; }
    .uploader okr-avatar-user { display: flex; align-items: center; gap: 0.5rem; }
    .uploader okr-avatar-user ::ng-deep ion-avatar { width: 32px; height: 32px; padding: 0; margin: 0; }
    .section-title { margin: 1.25rem 0 0.5rem; font-weight: 600; color: var(--ion-color-medium); }
    .hint { color: var(--ion-color-medium); font-style: italic; }
  `],
  template: `
    <okr-header [i18n]="{ title: labels().title }" [isModal]="true" />
    <ion-content class="ion-padding">
      <div class="preview">
        @if (downloadUrl(); as url) {
          <img [src]="url" [alt]="fileName()" (load)="onPreviewLoad($event)" />
        } @else if (loading()) {
          <ion-spinner name="dots" />
        } @else {
          <p class="hint">{{ i18n.loadError() }}</p>
        }
      </div>

      <ion-grid>
        @for (row of rows(); track row.label) {
          <ion-row>
            <ion-col size="4"><strong>{{ row.label }}</strong></ion-col>
            @if (row.user) {
              <ion-col size="8" class="uploader">
                <okr-avatar-user [currentUser]="row.user" [showName]="true" />
              </ion-col>
            } @else {
              <ion-col size="8" class="value">
                <span>{{ row.value || '—' }}</span>
                @if (row.copyable && row.value) {
                  <okr-button-copy [value]="row.value" [i18n]="{}" />
                }
              </ion-col>
            }
          </ion-row>
        }
      </ion-grid>

      <div class="section-title">EXIF</div>
      @if (exifLoading()) {
        <ion-spinner name="dots" />
      } @else if (exifRows().length > 0) {
        <ion-grid>
          @for (row of exifRows(); track row.label) {
            <ion-row>
              <ion-col size="4"><strong>{{ row.label }}</strong></ion-col>
              <ion-col size="8" class="value">{{ row.value }}</ion-col>
            </ion-row>
          }
        </ion-grid>
      } @else {
        <p class="hint">{{ exifHint() || i18n.noExif() }}</p>
      }
    </ion-content>
  `,
})
export class ImageDetailModal implements OnInit {
  private readonly modalController = inject(ModalController);
  private readonly storage = inject(STORAGE);
  private readonly firestoreService = inject(FirestoreService);
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  /** Full storage path of the image, e.g. tenant/<tid>/section/<key>/file.jpg */
  public fullPath = input.required<string>();
  /** Optional extra context rows shown above the storage metadata. */
  public extraRows = input<ImageDetailRow[]>([]);
  public title = input<string>();
  public closeLabel = input<string>();

  // Domain-agnostic labels resolved here; a caller may still override title/closeLabel.
  protected readonly i18n = inject(I18nService).translateAll({
    title: '@shared/ui.image.title', close: '@shared/ui.close', name: '@shared/ui.image.name',
    path: '@shared/ui.image.path', mime: '@shared/ui.image.mime', size: '@shared/ui.image.size',
    created: '@shared/ui.image.created', modified: '@shared/ui.image.modified',
    uploadedBy: '@shared/ui.image.uploadedBy', resolution: '@shared/ui.image.resolution',
    md5: '@shared/ui.image.md5', downloadUrl: '@shared/ui.image.downloadUrl',
    noExif: '@shared/ui.image.noExif', exifError: '@shared/ui.image.exifError',
    loadError: '@shared/ui.image.loadError',
  });
  protected readonly labels = computed(() => ({
    title: this.title() ?? this.i18n.title(),
    close: this.closeLabel() ?? this.i18n.close(),
  }));

  protected readonly downloadUrl = signal<string | undefined>(undefined);
  /** true until the storage lookup has finished — success or failure; never leaves a spinner behind */
  protected readonly loading = signal(true);
  /** the storage rows; the resolution joins them once the preview (the original) has loaded */
  private readonly storageRows = signal<ImageDetailRow[]>([]);
  private readonly resolution = signal('');
  protected readonly rows = computed<ImageDetailRow[]>(() => {
    const rows = this.storageRows();
    const resolution = this.resolution();
    if (!resolution) return rows;
    const at = rows.findIndex((row) => row.label === this.i18n.size());
    const row = { label: this.i18n.resolution(), value: resolution };
    return at < 0 ? [...rows, row] : [...rows.slice(0, at + 1), row, ...rows.slice(at + 1)];
  });
  protected readonly exifLoading = signal(true);
  protected readonly exifRows = signal<ImageDetailRow[]>([]);
  /** Empty until an EXIF read actually fails; the template falls back to the generic no-EXIF hint. */
  protected readonly exifHint = signal('');

  protected fileName(): string {
    const p = decodeURIComponent((this.fullPath() ?? '').split('?')[0]);
    return p.split('/').pop() ?? p;
  }

  public async ngOnInit(): Promise<void> {
    const fullPath = this.fullPath() ?? '';
    const storagePath = toStoragePath(fullPath, this.imgixBaseUrl);

    // storage metadata + download URL. Everything that can throw — ref() included, which rejects
    // a non-storage URL synchronously — stays inside the try (the lazy Storage SDK load too), so a failure ends the loading state.
    let url: string | undefined;
    try {
      if (!storagePath) throw new Error(`ImageDetailModal: not a storage path: ${fullPath}`);
      const { getDownloadURL, getMetadata, ref } = await import('firebase/storage');
      const sref = ref(await this.storage(), storagePath);
      const [metadata, downloadUrl] = await Promise.all([getMetadata(sref), getDownloadURL(sref)]);
      const uploader = await this.readUploader(metadata.customMetadata?.[UPLOADED_BY_METADATA_KEY]);
      url = downloadUrl;
      this.downloadUrl.set(downloadUrl);
      this.storageRows.set([
        ...this.extraRows(),
        { label: this.i18n.name(),        value: this.fileName(), copyable: true },
        { label: this.i18n.path(),        value: storagePath, copyable: true },
        { label: this.i18n.mime(),        value: metadata.contentType ?? '' },
        { label: this.i18n.size(),        value: fileSizeUnit(metadata.size) },
        { label: this.i18n.created(),     value: this.formatIso(metadata.timeCreated) },
        { label: this.i18n.modified(),    value: this.formatIso(metadata.updated) },
        ...(uploader ? [{ label: this.i18n.uploadedBy(), value: '', user: uploader }] : []),
        { label: this.i18n.md5(),         value: metadata.md5Hash ?? '', copyable: true },
        { label: this.i18n.downloadUrl(), value: downloadUrl, copyable: true },
      ]);
    } catch (ex) {
      console.warn('ImageDetailModal: storage lookup failed', fullPath, ex);
      // an external http(s) image still gets a preview, just without storage metadata
      if (/^https?:\/\//.test(fullPath)) {
        url = fullPath;
        this.downloadUrl.set(fullPath);
      }
      this.storageRows.set([...this.extraRows(), { label: this.i18n.path(), value: fullPath, copyable: true }]);
    } finally {
      this.loading.set(false);
    }

    // EXIF parsed from the original bytes (NOT the imgix-transformed image)
    try {
      // Lazy: exifr is a 74 KB parser needed only when this modal actually opens. A static
      // import binds it into every consumer of the shared/ui barrel — which is how it ended
      // up in the dashboard's eager closure (spec 1.49, F1). See the lazy-loading skill.
      const exifr = url ? (await import('exifr')).default : undefined;
      const exif = url && exifr ? await exifr.parse(url, true) : undefined;
      this.exifRows.set(exif ? this.toExifRows(exif as Record<string, unknown>) : []);
    } catch {
      this.exifHint.set(this.i18n.exifError());
      this.exifRows.set([]);
    } finally {
      this.exifLoading.set(false);
    }
  }

  /**
   * The user who uploaded the file. Only uploads since 2026-11-27 carry the uid; an older file, a
   * deleted account or a users doc this caller may not read simply shows no uploader row.
   */
  private async readUploader(uid: string | undefined): Promise<UserModel | undefined> {
    if (!uid) return undefined;
    try {
      return await firstValueFrom(this.firestoreService.readModel<UserModel>(UserCollection, uid));
    } catch {
      return undefined;
    }
  }

  /** the preview shows the original, so its natural size is the resolution of the file */
  protected onPreviewLoad(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (img.naturalWidth > 0) this.resolution.set(`${img.naturalWidth} × ${img.naturalHeight} px`);
  }

  private toExifRows(exif: Record<string, unknown>): ImageDetailRow[] {
    return Object.entries(exif)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([label, v]) => ({ label, value: this.formatExifValue(v) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }

  private formatExifValue(v: unknown): string {
    if (v instanceof Date) return this.formatIso(v.toISOString());
    if (Array.isArray(v)) return v.join(', ');
    if (typeof v === 'number') return String(Math.round(v * 1000) / 1000);
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  /** Render an ISO 8601 timestamp as 'dd.mm.yyyy hh:mm:ss'. */
  private formatIso(iso: string): string {
    if (!iso || iso.length < 10) return iso;
    const [date, rest] = iso.split('T');
    const [y, m, d] = date.split('-');
    const time = (rest ?? '').substring(0, 8);
    return `${d}.${m}.${y}${time ? ' ' + time : ''}`;
  }

  protected close(): void {
    dismissOverlay(this.modalController, null, 'cancel');
  }
}
