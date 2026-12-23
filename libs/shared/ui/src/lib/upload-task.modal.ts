import { DecimalPipe } from '@angular/common';
import { Component, ElementRef, OnInit, afterNextRender, computed, inject, input, signal } from '@angular/core';
import {
  IonButton, IonContent, IonIcon, IonItem, IonLabel, IonList, IonProgressBar, ModalController
} from '@ionic/angular';
import type { UploadTask } from 'firebase/storage';

import { captureMessage } from '@sentry/angular';

import { attestAppCheck, uploadToFirebaseStorage } from '@okr/shared-config';
import { dismissOverlay, type UploadEntry } from '@okr/shared-util-angular';
import {
  describeUploadError, fill, isRetryableUploadError, uploadErrorReason, type UploadErrorReason
} from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';

import { Header } from './header';
import { PFX } from './scope';

/** Re-exported for existing callers; the type lives with UPLOAD_PRESENTER in shared-util-angular. */
export type { UploadEntry };

/** One retry after a retryable failure (dropped connection, stale App Check token). */
const MAX_UPLOAD_ATTEMPTS = 2;

/** Failed uploads reported since the app was loaded. */
let failureCount = 0;

interface UploadState {
  name: string;
  size: number;
  percentage: number;
  bytesTransferred: number;
  totalBytes: number;
  state: 'running' | 'paused' | 'success' | 'error' | 'pending';
  task?: UploadTask;
  downloadUrl?: string;
  /** why the last attempt failed, in plain words (only on state 'error') */
  reason?: UploadErrorReason;
}

@Component({
  selector: 'okr-upload-task-modal',
  standalone: true,
  imports: [
    DecimalPipe, SvgIconPipe,
    Header,
    IonContent, IonList, IonItem, IonLabel, IonProgressBar, IonIcon, IonButton,
  ],
  styles: [`
    ion-list { padding: 8px 0; }
    ion-item { --padding-start: 16px; --padding-end: 16px; --inner-padding-end: 0; }
    .file-info { display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px; }
    .file-name { font-weight: 500; font-size: 0.95rem; max-width: 60%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .file-size { font-size: 0.8rem; color: var(--ion-color-medium); }
    .progress-row { display: flex; align-items: center; gap: 8px; }
    ion-progress-bar { flex: 1; height: 6px; border-radius: 3px; }
    .pct-label { font-size: 0.8rem; color: var(--ion-color-medium); width: 38px; text-align: right; }
    .status-icon { font-size: 1.4rem; }
    .status-success { color: var(--ion-color-success); }
    .status-error { color: var(--ion-color-danger); }
    .reason-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 4px; }
    .reason { font-size: 0.8rem; color: var(--ion-color-danger); }
    .overall { padding: 8px 16px; }
    .overall-label { font-size: 0.85rem; margin-bottom: 4px; }
    .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 8px 16px; }
  `],
  template: `
    <!-- the close icon cancels the running uploads and hands back the finished files -->
    <okr-header [i18n]="{ title: title() }" [isModal]="true" [showCloseButton]="false"
      actionIcon="cancel" [actionTitle]="labels.close()" (actionClicked)="cancel()" />
    <ion-content>
      <ion-list lines="none">
        @for(item of uploadStates(); track item.name + $index) {
          <ion-item>
            <ion-label>
              <div class="file-info">
                <span class="file-name">{{ item.name }}</span>
                <span class="file-size">{{ formatBytes(item.size) }}</span>
              </div>
              @if(item.state === 'pending') {
                <div class="progress-row">
                  <ion-progress-bar value="0" color="medium" />
                  <span class="pct-label">—</span>
                </div>
              } @else if(item.state === 'running' || item.state === 'paused') {
                <div class="progress-row">
                  <ion-progress-bar [value]="item.percentage / 100" color="primary" />
                  <span class="pct-label">{{ item.percentage | number:'1.0-0' }}%</span>
                </div>
              } @else if(item.state === 'success') {
                <div class="progress-row">
                  <ion-progress-bar value="1" color="success" />
                  <ion-icon class="status-icon status-success" slot="end" src="{{'checkbox-circle' | svgIcon }}" />
                </div>
              } @else {
                <div class="progress-row">
                  <ion-progress-bar value="0" color="danger" />
                  <ion-icon class="status-icon status-error" slot="end" src="{{'cancel' | svgIcon }}" />
                </div>
                <div class="reason-row">
                  <span class="reason">{{ reasonLabel($index) }}</span>
                  <ion-button fill="clear" size="small" (click)="retryOne($index)"
                    [title]="labels.retry_all()" [attr.aria-label]="labels.retry_all()">
                    <ion-icon slot="icon-only" src="{{'reload' | svgIcon }}" />
                  </ion-button>
                </div>
              }
            </ion-label>
          </ion-item>
        }
      </ion-list>
      @if(showOverall()) {
        <div class="overall">
          <div class="overall-label">{{ overallLabel() }}</div>
          <ion-progress-bar [value]="overall()" color="primary" />
        </div>
      }
      @if(failed().length > 0) {
        <div class="actions">
          <ion-button fill="outline" color="medium" (click)="continueWithout()">{{ continueLabel() }}</ion-button>
          <ion-button color="primary" (click)="retryAll()">{{ labels.retry_all() }}</ion-button>
        </div>
      }
    </ion-content>
  `
})
export class UploadTaskModal implements OnInit {
  private readonly modalController = inject(ModalController);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef, { optional: true });

  public constructor() {
    // Every close path must go through finish(): backdrop click, Escape and the Android back button
    // dismiss the modal with role 'backdrop' / undefined, which would drop the finished files and
    // leave the running tasks uploading. Guard the own ion-modal once it is in the DOM.
    afterNextRender(() => {
      const modal = this.elementRef?.nativeElement.closest('ion-modal');
      if (modal) modal.canDismiss = this.canDismiss;
    });
  }

  // inputs
  public uploads = input.required<UploadEntry[]>();
  public title = input('Upload');

  // state
  public uploadStates = signal<UploadState[]>([]);
  private downloadUrls: (string | undefined)[] = [];
  /** set once the modal has handed its result back; later task callbacks change nothing */
  private dismissed = false;

  protected readonly labels = inject(I18nService).translateAll({
    close: PFX + 'close',
    total: PFX + 'upload.total',
    retry_all: PFX + 'upload.retry_all',
    continue_without_one: PFX + 'upload.continue_without_one',
    continue_without_many: PFX + 'upload.continue_without_many',
    reason_network: PFX + 'upload.reason_network',
    reason_too_large: PFX + 'upload.reason_too_large',
    reason_denied: PFX + 'upload.reason_denied',
    reason_cancelled: PFX + 'upload.reason_cancelled',
    reason_unknown: PFX + 'upload.reason_unknown',
  });

  /** share of all bytes uploaded so far, over every file (Σ bytesTransferred / Σ totalBytes) */
  protected readonly overall = computed<number>(() => {
    const states = this.uploadStates();
    const total = states.reduce((sum, s) => sum + s.totalBytes, 0);
    return total > 0 ? states.reduce((sum, s) => sum + s.bytesTransferred, 0) / total : 0;
  });
  /** the overall bar only helps with more than one file */
  protected readonly showOverall = computed(() => this.uploadStates().length > 1);
  protected readonly overallLabel = computed(() => fill(this.labels.total(), {
    done: this.uploadStates().filter(s => s.state === 'success').length,
    count: this.uploadStates().length,
  }));
  /** indexes of the files whose upload failed for good (after the automatic retry) */
  protected readonly failed = computed<number[]>(() =>
    this.uploadStates().flatMap((s, i) => s.state === 'error' ? [i] : []));
  protected readonly continueLabel = computed(() => this.failed().length === 1
    ? this.labels.continue_without_one()
    : this.labels.continue_without_many());

  public ngOnInit(): void {
    this.uploadStates.set(
      this.uploads().map(u => ({
        name: u.file.name,
        size: u.file.size,
        percentage: 0,
        bytesTransferred: 0,
        totalBytes: u.file.size,
        state: 'pending' as const,
      }))
    );

    this.downloadUrls = new Array(this.uploads().length).fill(undefined);
    this.uploads().forEach((entry, index) => this.startUpload(entry, index, 1));
  }

  private startUpload(entry: UploadEntry, index: number, attempt: number): void {
    if (this.dismissed) return; // closed while a retry was re-attesting
    // the Storage SDK loads on the first upload (it is not in the boot bundle)
    uploadToFirebaseStorage(entry.fullPath, entry.file, entry.bucket).then(
      ({ task }) => this.watchUpload(task, entry, index, attempt),
      (ex: unknown) => {
        if (this.dismissed) return;
        this.report('upload', entry, ex, attempt, false);
        this.setState(index, { state: 'error', reason: uploadErrorReason(describeUploadError(ex).code) });
        this.markCompleted();
      },
    );
  }

  private watchUpload(task: UploadTask, entry: UploadEntry, index: number, attempt: number): void {
    if (this.dismissed) { task.cancel(); return; }
    this.setState(index, { task, state: 'running', percentage: 0, bytesTransferred: 0, reason: undefined });

    task.on(
      'state_changed',
      (snapshot) => {
        if (this.dismissed) return;
        this.setState(index, {
          percentage: (snapshot.bytesTransferred / snapshot.totalBytes) * 100,
          bytesTransferred: snapshot.bytesTransferred,
          totalBytes: snapshot.totalBytes,
          state: snapshot.state as UploadState['state'],
        });
      },
      (ex) => {
        if (this.dismissed) return; // e.g. storage/canceled after cancel()
        const willRetry = attempt < MAX_UPLOAD_ATTEMPTS && isRetryableUploadError(describeUploadError(ex).code);
        this.report('upload', entry, ex, attempt, willRetry);
        if (willRetry) {
          void this.retryUpload(entry, index, attempt + 1);
          return;
        }
        this.setState(index, { state: 'error', reason: uploadErrorReason(describeUploadError(ex).code) });
        this.markCompleted();
      },
      () => {
        if (this.dismissed) return;
        // task.on() does not await this callback: an uncaught rejection here would surface as an
        // unhandled rejection AND leave the row running, so the modal would never dismiss.
        // No client read on the private bucket — the path is the success signal (spec 1.82 §4).
        const urlPromise: Promise<string> = entry.bucket === 'private'
          ? Promise.resolve(entry.fullPath)
          : import('firebase/storage').then(({ getDownloadURL }) => getDownloadURL(task.snapshot.ref));
        urlPromise
          .then((url) => {
            this.downloadUrls[index] = url;
            this.setState(index, { state: 'success', downloadUrl: url });
          })
          .catch((ex) => {
            this.report('getDownloadURL', entry, ex, attempt, false);
            this.setState(index, { state: 'error', reason: uploadErrorReason(describeUploadError(ex).code) });
          })
          .finally(() => this.markCompleted());
      }
    );
  }

  /**
   * Second (and last) attempt after a retryable failure. A dropped mobile connection and an App
   * Check token that went stale mid-upload both look like this, and `UploadService` attested only
   * once, BEFORE the first attempt — so re-attest (forced: the cached token may be the rejected
   * one) and start the upload from scratch. Attestation failure is not fatal, same reasoning as
   * `UploadService.attestBeforeUpload`: upload anyway and let the backend decide.
   */
  private async retryUpload(entry: UploadEntry, index: number, attempt: number): Promise<void> {
    this.setState(index, { state: 'pending', percentage: 0, bytesTransferred: 0 });
    try {
      await attestAppCheck(undefined, true);
    } catch {
      // ignore — see above
    }
    this.startUpload(entry, index, attempt);
  }

  private setState(index: number, patch: Partial<UploadState>): void {
    this.uploadStates.update(states => {
      const updated = [...states];
      updated[index] = { ...updated[index], ...patch };
      return updated;
    });
  }

  /**
   * Called whenever a file has ended. Closes the modal by itself only when every file succeeded;
   * a failed file keeps it open with its reason, a retry icon and the two buttons (spec 1.238 §6.8),
   * so the user learns that a file is missing instead of it silently coming back as `undefined`.
   */
  private markCompleted(): void {
    const states = this.uploadStates();
    if (states.every(s => s.state === 'success')) void this.finish();
  }

  /** Start one failed file again: re-attest (forced) and upload with a fresh automatic retry. */
  public retryOne(index: number): void {
    if (this.dismissed || this.uploadStates()[index]?.state !== 'error') return;
    void this.retryUpload(this.uploads()[index], index, 1);
  }

  /** «Erneut versuchen»: every failed file again. */
  public retryAll(): void {
    for (const index of this.failed()) this.retryOne(index);
  }

  /** «Ohne diese weiter»: close and hand back the successful files; failed ones stay `undefined`. */
  public async continueWithout(): Promise<void> {
    await this.finish();
  }

  /**
   * Close icon: cancel the uploads still running (the host never receives a half-uploaded file)
   * and hand back the files that are already done. Same result contract as a normal close.
   */
  public async cancel(): Promise<void> {
    await this.finish();
  }

  /**
   * `canDismiss` of the own ion-modal: only the modal's own result (role 'confirm', after finish())
   * may close it. Any other attempt runs the cancel path instead, which then closes the modal with
   * the finished files. Not awaited: Ionic holds its dismiss lock until this returns.
   */
  public readonly canDismiss = async (_data?: unknown, role?: string): Promise<boolean> => {
    if (this.dismissed && role === 'confirm') return true;
    void this.cancel();
    return false;
  };

  /** Hand the urls back exactly once, cancelling whatever is still running or waiting. */
  private async finish(): Promise<void> {
    if (this.dismissed) return;
    this.dismissed = true;
    for (const s of this.uploadStates()) {
      if (s.state !== 'success' && s.state !== 'error') s.task?.cancel();
    }
    await dismissOverlay(this.modalController, [...this.downloadUrls], 'confirm');
  }

  /**
   * Report a failed upload to Sentry.
   *
   * Until now BOTH failure paths called `error(undefined, ...)`, and `error()` with no
   * ToastController and the default `isDebugMode = false` does literally nothing — no console
   * line, no toast, no Sentry event (see `alert.util.ts`). The message it did not print was
   * `JSON.stringify(ex)`, which on a `FirebaseError` is `{}` anyway. A failed upload was
   * therefore invisible end to end: the modal flashed a red bar, dismissed, `addFiles` saw
   * `!downloadUrl` and silently skipped the file. That is why an iPhone user could report
   * "I cannot upload photos" and there was nothing whatsoever to look at.
   *
   * `captureMessage`, not `captureException`: an upload that fails on a rules denial or a dead
   * mobile connection is a normal outcome of a hostile network, not a crash — and the SDK's
   * error object carries no useful stack (it is constructed, not thrown from our code).
   */
  private report(
    stage: 'upload' | 'getDownloadURL', entry: UploadEntry, ex: unknown, attempt: number, willRetry: boolean
  ): void {
    const { code, message, status, serverResponse } = describeUploadError(ex);
    // A failure we are about to retry is a warning; only the attempt the user sees fail is an error.
    // Sentry drops an event whose message equals the previous one (dedupe integration), which hid
    // every failure after the first (SCS-C0). The running number keeps them apart, the fingerprint
    // keeps them in one issue.
    captureMessage(`Upload failed (${stage}): ${code} #${++failureCount}`, {
      fingerprint: ['upload-failed', stage, code],
      level: willRetry ? 'warning' : 'error',
      tags: {
        uploadStage: stage, uploadErrorCode: code, uploadAttempt: attempt, uploadWillRetry: willRetry,
        uploadHttpStatus: status ?? 'none',
      },
      extra: {
        serverResponse: serverResponse ?? '(none)',
        fullPath: entry.fullPath,
        fileName: entry.file.name,
        fileSize: entry.file.size,
        fileType: entry.file.type || '(empty)',
        message,
      },
    });
  }

  /** the plain-words reason of a failed row */
  protected reasonLabel(index: number): string {
    const reason = this.uploadStates()[index]?.reason ?? 'unknown';
    return this.labels[`reason_${reason}`]();
  }

  public formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
}
