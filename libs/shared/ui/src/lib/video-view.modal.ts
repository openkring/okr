import { Component, OnInit, inject, input, signal } from '@angular/core';
import { IonButton, IonButtons, IonContent, IonFooter, IonHeader, IonIcon, IonSpinner, IonTitle, IonToolbar, ModalController, ToastController } from '@ionic/angular';
import { captureException } from '@sentry/angular';

import { STORAGE } from '@okr/shared-config';
import { SvgIconPipe } from '@okr/shared-pipes';
import { copyToClipboardWithConfirmation, downloadToBrowser } from '@okr/shared-util-angular';
import { isSafeLinkTarget } from '@okr/shared-util-core';

/**
 * Full-screen playback of one album video.
 *
 * A plain <video>, not okr-video: the ix-player is the HLS player for the StreamingVideo path,
 * while the transcoding function hands us a finished H.264 mp4 that every browser plays natively.
 *
 * The source is either a signed imgix mp4 URL (private videos; Range verified, spec 1.82 §1) used
 * verbatim, or — for legacy videos — the Firebase download URL of the mp4 RENDERING. The download
 * button hands over the ORIGINAL.
 *
 * `shareUrl` (private videos only) adds a copy-link button for the canonical `/video/<docKey>`
 * link — never the signed URL, which expires and bypasses the access check.
 */
@Component({
  selector: 'okr-video-view-modal',
  standalone: true,
  imports: [IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonContent, IonFooter, IonIcon, IonSpinner, SvgIconPipe],
  styles: [`
    ion-content { --background: #000; }
    .player { display: flex; align-items: center; justify-content: center; min-height: 100%; }
    video { width: 100%; max-width: 1200px; max-height: 85dvh; background: #000; }
    .player-error { max-width: 32rem; padding: 1rem; color: #fff; text-align: center; }
    .actions { justify-content: space-evenly; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="dark">
        <ion-title>{{ title() }}</ion-title>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      <div class="player">
        @if (playUrl(); as src) {
          <video [src]="src" controls autoplay playsinline></video>
        } @else if (loadError()) {
          <p class="player-error">{{ errorLabel() }}</p>
        } @else {
          <ion-spinner name="dots" />
        }
      </div>
    </ion-content>
    <!-- Icon-only actions at the bottom: text labels in the header collided with the title on phones. -->
    <ion-footer>
      <ion-toolbar color="dark">
        <ion-buttons class="actions">
          @if (shareUrl()) {
            <ion-button (click)="copyLink()" [attr.aria-label]="copyLinkLabel()">
              <ion-icon slot="icon-only" src="{{ 'link' | svgIcon }}" />
            </ion-button>
          }
          <ion-button (click)="download()" [attr.aria-label]="downloadLabel()">
            <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
          </ion-button>
          <ion-button (click)="close()" [attr.aria-label]="closeLabel()">
            <ion-icon slot="icon-only" src="{{ 'cancel' | svgIcon }}" />
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-footer>
  `
})
export class VideoViewModal implements OnInit {
  private readonly modalController = inject(ModalController);
  private readonly storage = inject(STORAGE);
  private readonly toastController = inject(ToastController);

  // inputs (passed as componentProps)
  public storagePath = input('');                  // legacy: fullPath of the mp4 rendering (public bucket)
  // aliased on purpose: `playUrl` is already the resolved-source signal below (spec 1.82 brief)
  // eslint-disable-next-line @angular-eslint/no-input-rename
  public playUrlInput = input('', { alias: 'playUrl' });   // signed imgix mp4 URL of a private video
  public actionUrl = input('');                    // download URL of the original
  public title = input('');
  public downloadLabel = input('');
  public closeLabel = input('');
  public errorLabel = input('');
  /** Canonical video link to copy; empty = no copy button (legacy public videos). */
  public shareUrl = input('');
  public copyLinkLabel = input('');
  public linkCopiedLabel = input('');

  protected readonly playUrl = signal<string | undefined>(undefined);
  /** Set when the download URL could not be resolved — the spinner must not be the final state. */
  protected readonly loadError = signal(false);

  /**
   * Resolve the download URL of the mp4 rendering.
   *
   * The failure has to be caught here. `playUrl` staying undefined is the SPINNER state, so an
   * unhandled rejection left the modal spinning forever: the member is told nothing, waits, and
   * closes it — and because nothing is thrown into Angular's error handler either, no ticket is
   * ever filed. Both halves of that are fixed: a message where the player would be, and an
   * explicit Sentry report, since a console line reaches nobody (no app installs
   * captureConsoleIntegration).
   *
   * The storage path IS attached: it is a derived rendering under the album prefix, not member
   * content, and without it the report cannot be told apart from any other failed video.
   */
  public async ngOnInit(): Promise<void> {
    if (this.playUrlInput()) { this.playUrl.set(this.playUrlInput()); return; }
    try {
      const { getDownloadURL, ref } = await import('firebase/storage');
      const storage = await this.storage();
      this.playUrl.set(await getDownloadURL(ref(storage, this.storagePath())));
    } catch (ex) {
      this.loadError.set(true);
      captureException(ex, {
        tags: { albumVideo: 'download-url-failed' },
        extra: { storagePath: this.storagePath() },
      });
    }
  }

  protected async download(): Promise<void> {
    if (this.actionUrl() && isSafeLinkTarget(this.actionUrl())) await downloadToBrowser(this.toastController, this.actionUrl());
  }

  /**
   * The URL is known up front, so the clipboard write starts inside the click gesture — no await
   * before it (an awaited callable first lets the gesture expire and the write hangs silently).
   */
  protected async copyLink(): Promise<void> {
    await copyToClipboardWithConfirmation(this.toastController, this.shareUrl(), this.linkCopiedLabel());
  }

  protected close(): void {
    this.modalController.dismiss();
  }
}
