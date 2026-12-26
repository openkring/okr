import { provideImgixLoader } from '@angular/common';
import { Component, ElementRef, HostListener, computed, inject, input, linkedSignal, resource, signal, viewChild } from '@angular/core';
import { IonButton, IonContent, IonFooter, IonIcon, IonSpinner, ModalController, ToastController } from '@ionic/angular';

import { IMAGE_CONFIG_SHAPE, ImageConfig, ImageStyle, ImageType } from '@okr/shared-models';
import { ENV, IMAGE_REF_RESOLVER, STORAGE, offlineImageUrl, resolveImageUrl } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { addImgixParams, buildOverlayText, getImgixUrl, isSafeLinkTarget, toAbsoluteImageUrl, warn } from '@okr/shared-util-core';
import { copyToClipboardWithConfirmation, downloadToBrowser } from '@okr/shared-util-angular';

import { listenForGalleryKeys, toggleVideoPlayback } from './gallery-key.util';
import { Header } from './header';
import { ImgDirective } from './img.directive';
import { PinchZoom } from './pinch-zoom';
import { ImageDetailAction, ImageDetailModal, VideoInfo } from './image-detail.modal';
import { getStorageVideoUrl } from './storage-video-url';
import { VIEWER_I18N_KEYS } from './viewer-i18n';

/** A strip of pictures under the zoomed image; tapping one offers it to `select`. */
export interface ImageChoices {
  paths: string[];       // storage paths, including the one that is currently shown
  label: string;         // aria-label of the strip
  selectLabel: string;   // aria-label of a thumbnail
  /** Resolves to true when the picture was taken over; the viewer then shows it. */
  select: (path: string) => Promise<boolean>;
}

/** What the viewer needs to play one gallery video; resolved when the video is shown. */
export interface GalleryVideo {
  playUrl?: string;      // playable mp4 URL (signed, for a private video)
  storagePath?: string;  // legacy: storage path of the mp4 rendering, used when there is no playUrl
  downloadUrl?: string;  // the original; empty = no download button
  shareUrl?: string;     // canonical link to copy; empty = no copy button
  info?: VideoInfo;      // the facts behind the (i) button; none = no button
  error?: string;        // why the video cannot be played, shown in its place
}

/** Lets a gallery contain videos (ImageType.Video): how to resolve one, and the labels of its actions. */
export interface GalleryVideos {
  resolve: (video: ImageConfig) => Promise<GalleryVideo>;
  labels: { download: string; copyLink: string; linkCopied: string; error: string };
}

@Component({
  selector: 'okr-image-view-modal',
  standalone: true,
  imports: [
    Header, SvgIconPipe, PinchZoom, ImgDirective,
    IonContent, IonFooter, IonButton, IonIcon, IonSpinner
  ],
  providers: [
    provideImgixLoader('https://bkaiser.imgix.net')
  ],
  styles: [`
    ion-content {
      --background: #000;
    }
    .image-container {
      position: relative;
      width: 100%;
      min-height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #000;
    }
    /* The pinch surface spans the whole viewer so a gesture can start anywhere on the black
       backdrop, and its 'touch-action: none' (set by okrPinchZoom) keeps the BROWSER from
       turning the pinch into a page zoom of the fixed Ionic shell. */
    .zoom-surface {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    .zoom-surface img {
      width: auto;
      height: auto;
      max-width: 100%;
      max-height: min(85dvh, 100%);
      object-fit: contain;
      user-select: none;
      -webkit-user-drag: none;
    }
    /* Leaves a strip above for the round buttons and one below for the counter, so neither
       covers the native player controls. */
    .video-surface {
      position: absolute;
      inset: 3.5rem 0 2.75rem;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .video-surface video { width: 100%; max-width: 1200px; height: 100%; object-fit: contain; background: #000; }
    .video-error { max-width: 32rem; padding: 1rem 4rem; color: #fff; text-align: center; }
    /* Ionic's own hover tint is nearly invisible on a white button */
    @media (hover: hover) {
      ion-button { border-radius: 50%; transition: box-shadow 0.15s ease; }
      ion-button:hover { box-shadow: 0 0 0 4px var(--ion-color-primary); }
    }
    .nav-button {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      z-index: 10;
      --border-radius: 50%;
      --padding-start: 0;
      --padding-end: 0;
      width: 44px;
      height: 44px;
    }
    .nav-button.prev { left: 0.5rem; }
    .nav-button.next { right: 0.5rem; }
    .download-button, .info-button, .link-button {
      position: absolute;
      top: 0.5rem;
      z-index: 10;
      --border-radius: 50%;
      --padding-start: 0;
      --padding-end: 0;
      width: 44px;
      height: 44px;
    }
    .download-button { right: 0.5rem; }
    .info-button, .link-button { left: 0.5rem; }
    .info-button + .link-button { left: calc(1rem + 44px); }
    .caption {
      position: absolute;
      left: 0; right: 0; bottom: 0;
      z-index: 10;
      padding: 10px 16px 2.5rem;
      font-size: 0.8rem;
      line-height: 1.25;
      color: #fff;
      white-space: pre-line;
      text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
      background: linear-gradient(to top, rgba(0, 0, 0, 0.65), rgba(0, 0, 0, 0));
      pointer-events: none;
    }
    .choices {
      display: flex;
      gap: 8px;
      overflow-x: auto;
      padding: 8px 16px calc(8px + env(safe-area-inset-bottom));
      background: #000;
    }
    .choices button {
      flex: 0 0 auto;
      width: 64px;
      height: 64px;
      padding: 0;
      border: 2px solid transparent;
      border-radius: 8px;
      overflow: hidden;
      background: none;
      opacity: 0.7;
      cursor: pointer;
    }
    .choices button.current { border-color: #fff; opacity: 1; cursor: default; }
    .choices button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .choices img { width: 100%; height: 100%; object-fit: cover; }
    .counter {
      position: absolute;
      bottom: 0.5rem;
      left: 50%;
      transform: translateX(-50%);
      z-index: 10;
      padding: 2px 10px;
      border-radius: 12px;
      background: rgba(0, 0, 0, 0.55);
      color: #fff;
      font-size: 0.8rem;
    }
  `],
  template: `
      <okr-header [i18n]="{ title: currentTitle() }" [isModal]="true" [closeTitle]="i18n.close()" />
      <ion-content>
          <div class="image-container">
            @if (hasMultiple()) {
              <ion-button class="nav-button prev" fill="solid" color="light" (click)="prev()" [title]="i18n.previous()" [attr.aria-label]="i18n.previous()">
                <ion-icon slot="icon-only" src="{{ 'chevron-back' | svgIcon }}" />
              </ion-button>
            }
            @if (isVideo()) {
              <div class="video-surface">
                @if (video.value(); as current) {
                  @if (current.playUrl) {
                    <video #player [src]="current.playUrl" controls autoplay playsinline></video>
                  } @else {
                    <p class="video-error">{{ current.error }}</p>
                  }
                } @else {
                  <ion-spinner name="dots" color="light" />
                }
              </div>
              @if (video.value()?.info && video.value()?.playUrl) {
                <ion-button class="info-button" fill="solid" color="light" (click)="showInfo()" [title]="i18n.info()" [attr.aria-label]="i18n.info()">
                  <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
                </ion-button>
              }
              @if (video.value()?.shareUrl) {
                <ion-button class="link-button" fill="solid" color="light" (click)="copyVideoLink()" [title]="videos()?.labels?.copyLink ?? ''" [attr.aria-label]="videos()?.labels?.copyLink">
                  <ion-icon slot="icon-only" src="{{ 'link' | svgIcon }}" />
                </ion-button>
              }
              @if (video.value()?.downloadUrl) {
                <ion-button class="download-button" fill="solid" color="light" (click)="downloadVideo()" [title]="videos()?.labels?.download ?? ''" [attr.aria-label]="videos()?.labels?.download">
                  <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
                </ion-button>
              }
            } @else {
              <div class="zoom-surface" [okrPinchZoom]="image" [resetKey]="imgixUrl()">
                <img #image [src]="imgixUrl()" [alt]="currentAltText()" />
              </div>
              @if (caption(); as caption) {
                <div class="caption">{{ caption }}</div>
              }
              @if (hasInfo()) {
                <ion-button class="info-button" fill="solid" color="light" (click)="showInfo()" [title]="i18n.info()" [attr.aria-label]="i18n.info()">
                  <ion-icon slot="icon-only" src="{{ 'info-circle' | svgIcon }}" />
                </ion-button>
              }
              <ion-button class="download-button" fill="solid" color="light" (click)="download()" [title]="i18n.download()" [attr.aria-label]="i18n.download()">
                <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
              </ion-button>
            }
            @if (hasMultiple()) {
              <ion-button class="nav-button next" fill="solid" color="light" (click)="next()" [title]="i18n.next()" [attr.aria-label]="i18n.next()">
                <ion-icon slot="icon-only" src="{{ 'chevron-forward' | svgIcon }}" />
              </ion-button>
              <div class="counter">{{ currentIndex() + 1 }} / {{ gallery().length }}</div>
            }
          </div>
      </ion-content>
      @if (choices(); as choices) {
        @if (choices.paths.length > 1) {
          <ion-footer class="ion-no-border">
            <div class="choices" role="group" [attr.aria-label]="choices.label">
              @for (path of choices.paths; track path) {
                <button type="button" [class.current]="path === currentUrl()" [attr.aria-label]="choices.selectLabel"
                  [attr.aria-current]="path === currentUrl() ? 'true' : null" (click)="choose(path)">
                  <img okrImg [src]="thumbnailUrl(path)" alt="" />
                </button>
              }
            </div>
          </ion-footer>
        }
      }
  `
})
export class ImageViewModal {
  private readonly env = inject(ENV);
  private readonly imageRefResolver = inject(IMAGE_REF_RESOLVER, { optional: true });
  private readonly storage = inject(STORAGE);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);

  protected readonly i18n = inject(I18nService).translateAll(VIEWER_I18N_KEYS);
  /** the (i) dialog is open: the keyboard belongs to it */
  private readonly infoOpen = signal(false);

  // inputs
  // Single-image entry point (kept for callers that zoom one image).
  public url = input('');
  public altText = input('');
  public title = input('');
  public style = input.required<ImageStyle>();
  // Gallery entry point: when more than one image is passed, prev/next navigation
  // (buttons + ArrowLeft/ArrowRight + < / >) pages through the list, wrapping at both ends.
  public images = input<ImageConfig[]>([]);
  public startIndex = input(0);
  /** Required when `images` contains videos: they play in place, Space pauses and resumes. */
  public videos = input<GalleryVideos | undefined>();
  /** Optional command of the (i) dialog, asked for the shown image (e.g. «Als Ordnerbild wählen»). */
  public detailAction = input<((image: ImageConfig) => ImageDetailAction | undefined) | undefined>();
  // Picker entry point (single image only): a strip of pictures the shown one can be replaced with.
  public choices = input<ImageChoices | undefined>();

  // passing constants to the template
  protected imgixBaseUrl = this.env.services.imgixBaseUrl;

  /** The single image: the `url` input until a picture of the strip is taken over. */
  private readonly shownUrl = linkedSignal(() => this.url());
  private choosing = false;

  // The effective list to page through: the gallery when provided, otherwise the single image.
  protected gallery = computed<ImageConfig[]>(() => {
    const images = this.images();
    if (images.length > 0) return images;
    return [{ ...IMAGE_CONFIG_SHAPE, url: this.shownUrl(), altText: this.altText(), label: this.title() }];
  });
  protected hasMultiple = computed(() => this.gallery().length > 1);
  protected hasInfo = computed(() => !this.currentUrl().startsWith('http'));

  // Writable, seeded once from startIndex (a static input); user navigation writes it directly.
  protected currentIndex = linkedSignal(() => this.startIndex());

  protected current = computed(() => this.gallery()[this.currentIndex()] ?? this.gallery()[0]);
  protected currentTitle = computed(() => this.current().label || this.title());
  protected isVideo = computed(() => this.current().type === ImageType.Video);
  private readonly player = viewChild<ElementRef<HTMLVideoElement>>('player');

  /** The shown video; undefined while it resolves. Never rejects: a failure is a value with `error`. */
  protected readonly video = resource({
    params: () => this.isVideo() ? this.current() : undefined,
    loader: ({ params }) => this.loadVideo(params),
  });

  /** the stored address: for the info dialog, the choices and the download, never a device url */
  protected currentUrl = computed(() => resolveImageUrl(this.imageRefResolver, this.current().url));
  protected currentAltText = computed(() => this.current().altText);
  // Untertitel / Quelle of the current image, rendered as DOM over the letterboxed image
  protected caption = computed(() => buildOverlayText(this.current()));

  // computed
  // Full-screen view: request the whole image (fit=max, no aspect-ratio crop) up to a large
  // width; `object-fit: contain` then letterboxes it. Prepend the imgix base URL only for
  // storage paths ('tenant/...') — external/asset/imgix URLs are already absolute.
  private readonly hostedImgixUrl = computed(() => {
    const url = getImgixUrl(this.currentUrl(), 'auto=format,compress,enhance&fit=max&w=2000');
    return toAbsoluteImageUrl(url, this.imgixBaseUrl);
  });
  /** the image to show: the copy saved on this device, else the hosted one */
  protected imgixUrl = computed(() => offlineImageUrl(this.currentUrl()) ?? this.hostedImgixUrl());

  constructor() {
    listenForGalleryKeys({
      isVideo: this.isVideo,
      hasMultiple: this.hasMultiple,
      next: () => this.next(),
      prev: () => this.prev(),
      togglePlayback: () => toggleVideoPlayback(this.player()?.nativeElement),
      enabled: () => !this.infoOpen(),
    });
  }

  private async loadVideo(image: ImageConfig): Promise<GalleryVideo> {
    const videos = this.videos();
    const failed = { error: videos?.labels.error ?? '' };
    if (!videos) return failed;
    try {
      const video = await videos.resolve(image);
      if (video.playUrl || video.error || !video.storagePath) return video;
      const playUrl = await getStorageVideoUrl(this.storage, video.storagePath);
      return playUrl ? { ...video, playUrl } : { ...video, ...failed };
    } catch (ex) {
      warn(`ImageViewModal: resolving a video failed: ${ex}`);
      return failed;
    }
  }

  protected async downloadVideo(): Promise<void> {
    const url = this.video.value()?.downloadUrl;
    if (url && isSafeLinkTarget(url)) await downloadToBrowser(this.toastController, url);
  }

  /** No await before the clipboard write: it has to start inside the click gesture. */
  protected async copyVideoLink(): Promise<void> {
    await copyToClipboardWithConfirmation(this.toastController, this.video.value()?.shareUrl ?? '', this.videos()?.labels.linkCopied ?? '');
  }

  protected async download(): Promise<void> {
    await downloadToBrowser(this.toastController, this.hostedImgixUrl());
  }

  /**
   * For an image the info modal reads storage metadata + EXIF, so it only works for storage paths;
   * for a video it shows what `videos.resolve` gave.
   */
  protected async showInfo(): Promise<void> {
    if (this.infoOpen()) return;
    this.infoOpen.set(true);
    try {
      const image = this.current();
      const video = this.isVideo() ? this.video.value() : undefined;
      this.player()?.nativeElement.pause();
      const modal = await this.modalController.create({
        component: ImageDetailModal,
        componentProps: video?.info
          ? { fullPath: video.info.path, title: this.currentTitle(), video: { playUrl: video.playUrl ?? '', info: video.info }, action: this.detailAction()?.(image) }
          : {
            fullPath: this.currentUrl(),
            title: this.currentAltText() || (this.currentUrl().split('/').pop() ?? ''),
            action: this.detailAction()?.(image),
          },
      });
      await modal.present();
      await modal.onWillDismiss();
    } finally {
      this.infoOpen.set(false);
    }
  }

  protected thumbnailUrl(path: string): string {
    return `${this.imgixBaseUrl}/${addImgixParams(path, 128)}`;
  }

  /** `select` asks for confirmation: a second tap before its alert is up must not open another one. */
  protected async choose(path: string): Promise<void> {
    const choices = this.choices();
    if (!choices || this.choosing || path === this.currentUrl()) return;
    this.choosing = true;
    try {
      if (await choices.select(path)) this.shownUrl.set(path);
    } finally {
      this.choosing = false;
    }
  }

  protected next(): void {
    const count = this.gallery().length;
    this.currentIndex.set((this.currentIndex() + 1) % count);
  }

  protected prev(): void {
    const count = this.gallery().length;
    this.currentIndex.set((this.currentIndex() - 1 + count) % count);
  }

  /**
   * Last line of defence against the browser zooming the PAGE: `okrPinchZoom` already covers the
   * image surface, this catches a pinch that starts on the header/caption. WebKit-only event.
   */
  @HostListener('gesturestart', ['$event'])
  @HostListener('gesturechange', ['$event'])
  protected onGesture(event: Event): void {
    event.preventDefault();
  }
}
