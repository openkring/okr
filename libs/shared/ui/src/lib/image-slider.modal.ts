import { Component, HostListener, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import { IonButton, IonContent, IonIcon, ModalController } from '@ionic/angular';

import { ImageConfig, ImageStyle } from '@okr/shared-models';
import { ENV, IMAGE_REF_RESOLVER, resolveImageUrl } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { buildOverlayText, getImgixUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';
import { dismissOverlay } from '@okr/shared-util-angular';

import { listenForGalleryKeys } from './gallery-key.util';
import { VIEWER_I18N_KEYS } from './viewer-i18n';

/**
 * Full-screen, edge-to-edge image slider overlay (ImageActionType.OpenSlider).
 *
 * Unlike the framed {@link ImageViewModal} zoom, this is an immersive dark overlay with minimal
 * chrome: a floating close button, prev/next chevrons and a counter. The image is shown with its
 * original proportions (`object-fit: contain`) — the whole image is always visible, letterboxed
 * against black. Navigation: prev/next buttons, ArrowLeft/ArrowRight and < / > keys; Escape closes.
 * With `autoplaySeconds` it is a slideshow: it starts by itself; a button and Space pause and resume it.
 */
@Component({
  selector: 'okr-image-slider-modal',
  standalone: true,
  imports: [
    SvgIconPipe,
    IonContent, IonButton, IonIcon
  ],
  styles: [`
    ion-content {
      --background: #000;
    }
    .slider-container {
      position: relative;
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #000;
    }
    .slider-container img {
      max-width: 100%;
      max-height: 100dvh;
      width: auto;
      height: auto;
      object-fit: contain;
    }
    .close-button, .play-button {
      position: absolute;
      top: 0.75rem;
      right: 0.75rem;
      z-index: 20;
      --border-radius: 50%;
      --padding-start: 0;
      --padding-end: 0;
      width: 44px;
      height: 44px;
    }
    .play-button { right: calc(1.25rem + 44px); }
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
    .caption {
      position: absolute;
      left: 0; right: 0; bottom: 0;
      z-index: 10;
      padding: 10px 16px 2.75rem;
      font-size: 0.8rem;
      line-height: 1.25;
      color: #fff;
      white-space: pre-line;
      text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
      background: linear-gradient(to top, rgba(0, 0, 0, 0.65), rgba(0, 0, 0, 0));
      pointer-events: none;
    }
    .counter {
      position: absolute;
      bottom: 0.75rem;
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
      <ion-content [fullscreen]="true">
        <div class="slider-container">
          <ion-button class="close-button" fill="solid" color="light" (click)="close()" [title]="i18n.close()" [attr.aria-label]="i18n.close()">
            <ion-icon slot="icon-only" src="{{ 'cancel' | svgIcon }}" />
          </ion-button>
          @if (isSlideshow()) {
            <ion-button class="play-button" fill="solid" color="light" (click)="togglePlay()" [title]="playLabel()" [attr.aria-label]="playLabel()">
              <ion-icon slot="icon-only" src="{{ (playing() ? 'stop' : 'play') | svgIcon }}" />
            </ion-button>
          }
          @if (hasMultiple()) {
            <ion-button class="nav-button prev" fill="solid" color="light" (click)="prev()" [title]="i18n.previous()" [attr.aria-label]="i18n.previous()">
              <ion-icon slot="icon-only" src="{{ 'chevron-back' | svgIcon }}" />
            </ion-button>
          }
          <img [src]="imgixUrl()" [alt]="currentAltText()" (load)="settledUrl.set(imgixUrl())" (error)="settledUrl.set(imgixUrl())" />
          @if (caption(); as caption) {
            <div class="caption">{{ caption }}</div>
          }
          @if (hasMultiple()) {
            <ion-button class="nav-button next" fill="solid" color="light" (click)="next()" [title]="i18n.next()" [attr.aria-label]="i18n.next()">
              <ion-icon slot="icon-only" src="{{ 'chevron-forward' | svgIcon }}" />
            </ion-button>
            <div class="counter">{{ currentIndex() + 1 }} / {{ images().length }}</div>
          }
        </div>
      </ion-content>
  `
})
export class ImageSliderModal {
  private env = inject(ENV);
  private readonly imageRefResolver = inject(IMAGE_REF_RESOLVER, { optional: true });
  private modalController = inject(ModalController);

  // inputs
  public images = input.required<ImageConfig[]>();
  public startIndex = input(0);
  // the viewer always shows the image's own Untertitel / Quelle (buildOverlayText), whatever the position
  public style = input.required<ImageStyle>();

  /** > 0: advance by itself, this long per image; 0 = only by hand */
  public autoplaySeconds = input(0);

  protected readonly i18n = inject(I18nService).translateAll(VIEWER_I18N_KEYS);

  // passing constants to the template
  protected imgixBaseUrl = this.env.services.imgixBaseUrl;

  protected hasMultiple = computed(() => this.images().length > 1);

  protected readonly isSlideshow = computed(() => this.autoplaySeconds() > 0 && this.hasMultiple());
  protected readonly playing = signal(true);
  protected readonly playLabel = computed(() => this.playing() ? this.i18n.pause() : this.i18n.play());
  /** the url that has loaded (or failed): the time per image starts when the image is on screen */
  protected readonly settledUrl = signal('');

  // Writable, seeded once from startIndex (a static input); user navigation writes it directly.
  protected currentIndex = linkedSignal(() => this.startIndex());

  protected current = computed(() => this.images()[this.currentIndex()] ?? this.images()[0]);
  protected currentAltText = computed(() => this.current()?.altText ?? '');
  // Untertitel / Quelle of the current image, rendered as DOM over the letterboxed image
  protected caption = computed(() => {
    const image = this.current();
    return image ? buildOverlayText(image) : '';
  });

  // Full-screen view: request the whole image (fit=max, no aspect-ratio crop) up to a large
  // width; `object-fit: contain` then letterboxes it. Prepend the imgix base URL only for
  // storage paths ('tenant/...') — external/asset/imgix URLs are already absolute.
  // Inline `data:`/`blob:` images (e.g. the diary's private Drive photos, which the browser
  // cannot fetch itself) are not imgix sources at all and go straight to <img>.
  protected imgixUrl = computed(() => {
    const raw = resolveImageUrl(this.imageRefResolver, this.current()?.url);
    if (raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
    const url = getImgixUrl(raw, 'auto=format,compress,enhance&fit=max&w=2400');
    return toAbsoluteImageUrl(url, this.imgixBaseUrl);
  });

  constructor() {
    listenForGalleryKeys({
      isVideo: this.isSlideshow,
      hasMultiple: this.hasMultiple,
      next: () => this.next(),
      prev: () => this.prev(),
      togglePlayback: () => this.togglePlay(),
    });
    effect((onCleanup) => {
      this.currentIndex();   // paging by hand restarts the time, also between two equal urls
      if (!this.isSlideshow() || !this.playing() || this.settledUrl() !== this.imgixUrl()) return;
      const timer = setTimeout(() => this.next(), this.autoplaySeconds() * 1000);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected togglePlay(): void {
    this.playing.update((playing) => !playing);
  }

  protected next(): void {
    const count = this.images().length;
    this.currentIndex.set((this.currentIndex() + 1) % count);
  }

  protected prev(): void {
    const count = this.images().length;
    this.currentIndex.set((this.currentIndex() - 1 + count) % count);
  }

  protected close(): void {
    dismissOverlay(this.modalController);
  }

  @HostListener('document:keydown', ['$event'])
  protected onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    this.close();
    event.preventDefault();
  }
}
