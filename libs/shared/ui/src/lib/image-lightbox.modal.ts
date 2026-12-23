import { Component, ElementRef, computed, effect, inject, input, linkedSignal, resource, signal, viewChild } from '@angular/core';
import {
  IonButton, IonButtons, IonContent, IonHeader,
  IonIcon, IonSpinner, IonTitle, IonToolbar, ModalController, ToastController
} from '@ionic/angular';
import { copyToClipboardWithConfirmation, dismissOverlay, downloadFile, downloadToBrowser } from '@okr/shared-util-angular';
import { isSafeLinkTarget, warn } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';

import { listenForGalleryKeys, toggleVideoPlayback } from './gallery-key.util';
import type { GalleryVideo, GalleryVideos } from './image-view.modal';
import { VIEWER_I18N_KEYS } from './viewer-i18n';

export interface LightboxImage {
  /** What to show right away — may be a scaled preview when `resolveFull` is given. */
  mediaUrl: string;
  filename: string;
  /**
   * Loads the full-resolution original ('' on failure). Called when the image is shown;
   * the original replaces `mediaUrl` on arrival and is what "download" saves.
   */
  resolveFull?: () => Promise<string>;
  /** Makes this item a video, played in place: resolved each time it is shown. `mediaUrl` is unused then. */
  resolveVideo?: () => Promise<Omit<GalleryVideo, 'storagePath'>>;
}

@Component({
  selector: 'okr-image-lightbox-modal',
  standalone: true,
  imports: [
    IonHeader, IonToolbar, IonTitle, IonButtons, IonButton, IonIcon, IonContent, IonSpinner,
    SvgIconPipe
  ],
  styles: [`
    ion-content { --background: #000; }
    .lightbox-img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .lightbox-img--svg {
      background: #fff;
      padding: 16px;
      box-sizing: border-box;
    }
    .lightbox-video {
      width: 100%;
      height: 100%;
      box-sizing: border-box;
      padding-bottom: env(safe-area-inset-bottom);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .lightbox-video video { width: 100%; height: 100%; object-fit: contain; background: #000; }
    .lightbox-video p { max-width: 32rem; padding: 1rem; color: #fff; text-align: center; }
    ion-title { color: #fff; font-size: 0.9rem; }
    ion-button { --background-hover: #fff; --background-hover-opacity: 0.25; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="dark">
        <ion-buttons slot="start">
          @if (images().length > 1) {
            <ion-button [title]="i18n.previous()" [attr.aria-label]="i18n.previous()" (click)="prev()">
              <ion-icon slot="icon-only" src="{{'chevron-back' | svgIcon }}" />
            </ion-button>
          }
          @if (video.value()?.shareUrl) {
            <ion-button [title]="videoLabels()?.copyLink ?? ''" [attr.aria-label]="videoLabels()?.copyLink" (click)="copyVideoLink()">
              <ion-icon slot="icon-only" src="{{'link' | svgIcon }}" />
            </ion-button>
          }
        </ion-buttons>
        <ion-title>
          {{ currentImage().filename }}
          @if (images().length > 1) { ({{ currentIndex() + 1 }}/{{ images().length }}) }
        </ion-title>
        <ion-buttons slot="end">
          @if (images().length > 1) {
            <ion-button [title]="i18n.next()" [attr.aria-label]="i18n.next()" (click)="next()">
              <ion-icon slot="icon-only" src="{{'chevron-forward' | svgIcon }}" />
            </ion-button>
          }
          <!-- disabled, not hidden, while a video resolves: the buttons must not move while paging -->
          <ion-button [disabled]="isVideo() && !video.value()?.downloadUrl" [title]="downloadLabel()" [attr.aria-label]="downloadLabel()" (click)="download()">
            <ion-icon slot="icon-only" src="{{'download' | svgIcon }}" />
          </ion-button>
          @if (actionsLabel()) {
            <ion-button [title]="actionsLabel()" [attr.aria-label]="actionsLabel()" (click)="actions()">
              <ion-icon slot="icon-only" src="{{'ellipsis-vertical' | svgIcon }}" />
            </ion-button>
          }
          <ion-button [title]="i18n.close()" [attr.aria-label]="i18n.close()" (click)="close()">
            <ion-icon slot="icon-only" src="{{'cancel' | svgIcon }}" />
          </ion-button>
        </ion-buttons>
      </ion-toolbar>
    </ion-header>
    <ion-content>
      @if (isVideo()) {
        <div class="lightbox-video">
          @if (video.value(); as current) {
            @if (current.playUrl && !playbackFailed()) {
              <video #player [src]="current.playUrl" controls autoplay playsinline (error)="playbackFailed.set(true)"></video>
            } @else {
              <p>{{ current.error || videoLabels()?.error }}</p>
            }
          } @else {
            <ion-spinner name="dots" color="light" />
          }
        </div>
      } @else {
        <img class="lightbox-img" [class.lightbox-img--svg]="isSvg()" [src]="displayUrl()" [alt]="currentImage().filename" />
      }
    </ion-content>
  `
})
export class ImageLightboxModal {
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  protected readonly i18n = inject(I18nService).translateAll(VIEWER_I18N_KEYS);

  images = input.required<LightboxImage[]>();
  initialIndex = input.required<number>();
  /**
   * When set, a «⋯» button (with this accessible label) closes the lightbox with role `actions`
   * and the index of the shown image, so the caller can open its actions (e.g. the chat sheet).
   */
  actionsLabel = input('');
  /** Required when `images` contains videos. */
  videoLabels = input<GalleryVideos['labels'] | undefined>();

  protected currentIndex = linkedSignal(() => this.initialIndex());
  protected currentImage = computed(() => this.images()[this.currentIndex()]);
  protected isSvg = computed(() => this.currentImage().filename.toLowerCase().endsWith('.svg'));
  /** index → resolved original, filled in as each image is shown. */
  private readonly fullUrls = signal<ReadonlyMap<number, string>>(new Map());
  private readonly pendingFull = new Map<number, Promise<string>>();
  protected displayUrl = computed(() => this.fullUrls().get(this.currentIndex()) || this.currentImage().mediaUrl);

  protected readonly isVideo = computed(() => !!this.currentImage().resolveVideo);
  protected readonly downloadLabel = computed(() => (this.isVideo() && this.videoLabels()?.download) || this.i18n.download());
  private readonly player = viewChild<ElementRef<HTMLVideoElement>>('player');
  /** The browser could not play the shown video (codec, network); reset when another one is shown. */
  protected readonly playbackFailed = linkedSignal({ source: () => this.currentIndex(), computation: () => false });
  /** The shown video; undefined while it resolves. Never rejects: a failure is a value with `error`. */
  protected readonly video = resource({
    params: () => this.isVideo() ? this.currentImage() : undefined,
    loader: ({ params }) => this.loadVideo(params),
  });

  constructor() {
    listenForGalleryKeys({
      isVideo: this.isVideo,
      hasMultiple: () => this.images().length > 1,
      next: () => this.next(),
      prev: () => this.prev(),
      togglePlayback: () => toggleVideoPlayback(this.player()?.nativeElement),
    });
    effect(() => { void this.loadFull(this.currentIndex()); });
  }

  private async loadVideo(item: LightboxImage): Promise<GalleryVideo> {
    const failed = { error: this.videoLabels()?.error ?? '' };
    try {
      return await item.resolveVideo?.() ?? failed;
    } catch (ex) {
      warn(`ImageLightboxModal: resolving a video failed: ${ex}`);
      return failed;
    }
  }

  /** No await before the clipboard write: it has to start inside the click gesture. */
  protected async copyVideoLink(): Promise<void> {
    await copyToClipboardWithConfirmation(this.toastController, this.video.value()?.shareUrl ?? '', this.videoLabels()?.linkCopied ?? '');
  }

  /** Resolve the original of image `index` once; later calls share the same promise. */
  private loadFull(index: number): Promise<string> {
    const image = this.images()[index];
    if (!image?.resolveFull) return Promise.resolve(image?.mediaUrl ?? '');
    let pending = this.pendingFull.get(index);
    if (!pending) {
      pending = image.resolveFull().then(url => {
        if (url) this.fullUrls.update(prev => new Map(prev).set(index, url));
        else this.pendingFull.delete(index); // failed — the next view of this image tries again
        return url || image.mediaUrl;
      });
      this.pendingFull.set(index, pending);
    }
    return pending;
  }

  protected async actions(): Promise<void> {
    await dismissOverlay(this.modalController, this.currentIndex(), 'actions');
  }

  /** Previous image; wraps from the first to the last. */
  protected prev(): void {
    this.step(-1);
  }

  /** Next image; wraps from the last back to the first. */
  protected next(): void {
    this.step(1);
  }

  private step(delta: number): void {
    const count = this.images().length;
    if (count < 2) return;
    this.currentIndex.set((this.currentIndex() + delta + count) % count);
  }

  /**
   * The url is usually a `blob:` (chat media), which Browser.open cannot show on iOS/Android
   * native — the tap did nothing there. downloadFile picks the share sheet on native and mobile
   * web and a real file save on desktop. A video behind an https url (album) is streamed by the
   * browser instead: it can be too large to hold in memory.
   */
  protected async download(): Promise<void> {
    const index = this.currentIndex();
    const videoUrl = this.isVideo() ? this.video.value()?.downloadUrl ?? '' : undefined;
    if (videoUrl !== undefined && !videoUrl.startsWith('blob:')) {
      if (videoUrl && isSafeLinkTarget(videoUrl)) await downloadToBrowser(this.toastController, videoUrl);
      return;
    }
    const url = videoUrl ?? await this.loadFull(index);
    if (!url) return;
    try {
      await downloadFile(url, this.images()[index]?.filename);
    } catch (error) {
      console.error('ImageLightboxModal: download failed', error);
    }
  }

  protected async close(): Promise<void> {
    await dismissOverlay(this.modalController);
  }
}
