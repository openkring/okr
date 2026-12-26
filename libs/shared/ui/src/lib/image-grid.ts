import { NgStyle } from '@angular/common';
import { Component, computed, CUSTOM_ELEMENTS_SCHEMA, inject, input, output } from '@angular/core';
import { IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonList, IonRow, IonThumbnail } from '@ionic/angular';

import { BackgroundStyle, ImageConfig, ImageStyle, ImageType } from '@okr/shared-models';
import { JpgUrlPipe, PdfUrlPipe, SvgIconPipe, ThumbnailUrlPipe } from '@okr/shared-pipes';
import { IMAGE_REF_RESOLVER, displayImageUrl } from '@okr/shared-config';
import { I18nService } from '@okr/shared-i18n';
import { collageTiles, fill, getBackgroundStyle, getPosterStyle, isDirectImageUrl, normalizeAlbumStyle } from '@okr/shared-util-core';

import { badgeFor, ImageBadge } from './image-badge';
import { IMAGE_GRID_I18N_KEYS } from './image-grid-i18n';
import { TileControl } from './tile-control.directive';
import { Video } from './video';

/**
 * The thumbnails of an album, in one of the album_style layouts, emitting the image the user
 * picked. Presentation only: it neither loads the images nor decides what happens on a click,
 * which is what lets the CMS album section (Firestore-backed, authenticated) and the public
 * album (publicApi-backed, anonymous) render identically from two very different sources.
 */
@Component({
  selector: 'okr-image-grid',
  standalone: true,
  imports: [
    NgStyle, JpgUrlPipe, PdfUrlPipe, ThumbnailUrlPipe, SvgIconPipe, Video, ImageBadge, TileControl,
    IonGrid, IonRow, IonCol, IonList, IonItem, IonLabel, IonThumbnail, IonIcon
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  styles: [`
    @media(min-width: 0px) { .pinterest-album { column-count: 2; } }
    @media(min-width: 420px) { .pinterest-album { column-count: 3; } }
    @media(min-width: 720px) { .pinterest-album { column-count: 4; } }
    .pinterest-image { margin: 2px; text-align: center; }
    .video-tile { position: relative; cursor: pointer; min-height: 200px; }
    .video-tile.pending {
      display: flex; align-items: center; justify-content: center;
      padding: 0.5rem; text-align: center; cursor: default;
      background: var(--ion-color-light); color: var(--ion-color-medium); font-size: 0.8rem;
    }
    .play-badge {
      position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
      font-size: 3rem; color: #fff;
      background: rgba(0, 0, 0, 0.45); border-radius: 50%; padding: 0.4rem;
      pointer-events: none;
    }
    /* collage (spec 1.113 §9.3): one large + two small on a 3-column grid, see collageTiles */
    .collage-album { display: grid; grid-template-columns: repeat(3, 1fr); grid-auto-rows: 160px; gap: 4px; }
    .collage-tile { position: relative; min-width: 0; min-height: 0; }
    .pinterest-image, .video-tile, .image-container { position: relative; }
    /* as high as the background tile's min-height, so the space is reserved before a lazy image has loaded */
    .thumb-image { display: block; width: 100%; height: 200px; object-fit: cover; }
    .collage-album img { width: 100%; height: 100%; object-fit: cover; border-radius: 4px; cursor: pointer; display: block; }
    /* above the neighbours, which would cover the ring */
    [role='button']:focus-visible { position: relative; z-index: 1; outline: 3px solid var(--ion-color-primary); outline-offset: 1px; }
  `],
  template: `
    @switch (shownStyle()) {
      @case('collage') {
        <div class="collage-album">
          @for (tile of collage(); track tile.index) {
            @if (images()[tile.index]; as image) {
              <div class="collage-tile" [style.grid-column]="'span ' + tile.colSpan" [style.grid-row]="'span ' + tile.rowSpan">
                <img
                  [src]="isDirectImageUrl(urlOf(image)) ? urlOf(image) : (urlOf(image) | jpgUrl)"
                  [alt]="image.altText ?? ''"
                  [okrTileControl]="nameOf(image, tile.index)" [tileEnabled]="interactive()" (click)="open(image)"
                />
                @if (badgeOf(image); as badge) { <okr-image-badge [text]="badge" /> }
              </div>
            }
          }
        </div>
      }
      @case('pinterest') {
        <!-- images are not strictly aligned and just take the space available -->
        <div class="pinterest-album">
          @for(image of images(); track $index) {
            <div class="pinterest-image">
              @switch(image.type) {
                @case(IT.StreamingVideo) { <okr-video [url]="urlOf(image)" /> }
                @case(IT.Video) {
                  @if (isPending(image)) {
                    <div class="video-tile pending">{{ pendingLabel() }}</div>
                  } @else if (isSignedPoster(image)) {
                    <div class="video-tile" [ngStyle]="posterStyle(image)" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)">
                      <ion-icon class="play-badge" src="{{ 'play' | svgIcon }}" />
                    </div>
                  } @else if (urlOf(image)) {
                    <div class="video-tile" [ngStyle]="backgroundStyle(image)" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)">
                      <ion-icon class="play-badge" src="{{ 'play' | svgIcon }}" />
                    </div>
                  } @else {
                    <div class="video-tile pending">{{ unavailableLabel() }}</div>
                  }
                }
                @case(IT.Pdf) { <img [src]="urlOf(image) | pdfUrl" [alt]="image.altText" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)" /> }
                @default { <img [src]="urlOf(image) | jpgUrl" [alt]="image.altText" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)" /> }
              }
              @if (badgeOf(image); as badge) { <okr-image-badge [text]="badge" /> }
            </div>
          }
        </div>
      }
      @case('avatar') {
        <ion-list>
          @for(image of images(); track $index) {
            <ion-item [button]="interactive()" (click)="open(image)">
              <ion-thumbnail slot="start">
                @if (image.type === IT.Video && isSignedPoster(image)) {
                  <!-- signed private poster: a complete URL, never re-prefixed (spec 1.82) -->
                  <img [src]="urlOf(image)" [alt]="image.altText" />
                } @else {
                  <img [src]="urlOf(image) | thumbnailUrl" [alt]="image.altText" />
                }
              </ion-thumbnail>
              <ion-label>{{ image.label }}</ion-label>
              @if (badgeOf(image); as badge) { <okr-image-badge slot="end" [inline]="true" [text]="badge" /> }
            </ion-item>
          }
        </ion-list>
      }
      @default { <!-- grid (default) and imgix -->
        <ion-grid>
          <ion-row>
            @for(image of images(); track $index) {
              <!-- 2 images on small screens, 3 on medium, 4 on large screens -->
              <ion-col size="6" size-xl="3" size-md="4">
                @switch(image.type) {
                  @case(IT.StreamingVideo) { <okr-video [url]="urlOf(image)" /> }
                  @case(IT.Video) {
                    @if (isPending(image)) {
                      <div class="video-tile pending">{{ pendingLabel() }}</div>
                    } @else if (isSignedPoster(image)) {
                      <div class="video-tile" [ngStyle]="posterStyle(image)" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)">
                        <ion-icon class="play-badge" src="{{ 'play' | svgIcon }}" />
                      </div>
                    } @else if (urlOf(image)) {
                      <div class="video-tile" [ngStyle]="backgroundStyle(image)" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)">
                        <ion-icon class="play-badge" src="{{ 'play' | svgIcon }}" />
                      </div>
                    } @else {
                      <div class="video-tile pending">{{ unavailableLabel() }}</div>
                    }
                  }
                  @default {
                    @if (thumbOf(image); as thumb) {
                      <div class="image-container" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)">
                        <img class="thumb-image" loading="lazy" [src]="thumb" [alt]="image.altText ?? ''" />
                        @if (badgeOf(image); as badge) { <okr-image-badge [text]="badge" /> }
                      </div>
                    } @else {
                      <div class="image-container" [ngStyle]="backgroundStyle(image)" [okrTileControl]="nameOf(image, $index)" [tileEnabled]="interactive()" (click)="open(image)">
                        @if (badgeOf(image); as badge) { <okr-image-badge [text]="badge" /> }
                      </div>
                    }
                  }
                }
              </ion-col>
            }
          </ion-row>
        </ion-grid>
      }
    }
  `
})
export class ImageGrid {
  // inputs
  public images = input.required<ImageConfig[]>();
  public imageStyle = input.required<ImageStyle>();
  public imgixBaseUrl = input.required<string>();
  public albumStyle = input('grid');
  /** Beschriftung der Wartekachel, solange die Function noch transkodiert. */
  public pendingLabel = input('');
  /** Beschriftung für ein privates Video, das für die Person nicht verfügbar ist. */
  public unavailableLabel = input('');
  /** optional small text per image, keyed by ImageConfig.label (travel journal: «❤ 2 · 💬 1») */
  public imageBadges = input<Record<string, string>>({});
  /** small version per image for the grid; the tile is then an <img loading="lazy"> instead of a background */
  public thumbUrls = input<Record<string, string>>({});

  /** false where a tap opens nothing (edit mode of the host): the tiles are then no controls */
  public interactive = input(true);

  // outputs
  public imageClicked = output<ImageConfig>();

  // derived
  private readonly i18n = inject(I18nService).translateAll(IMAGE_GRID_I18N_KEYS);
  protected readonly shownStyle = computed(() => normalizeAlbumStyle(this.albumStyle()));
  protected readonly collage = computed(() => collageTiles(this.images().length));
  protected readonly isDirectImageUrl = isDirectImageUrl;
  private readonly imageRefResolver = inject(IMAGE_REF_RESOLVER, { optional: true });

  /** the url to show: an avatar:/icon: reference resolved, any other url as is */
  protected urlOf(image: ImageConfig): string {
    return displayImageUrl(this.imageRefResolver, image.url);
  }

  // passing constants to template
  protected IT = ImageType;

  /** A private video's poster is a complete signed URL (spec 1.82) — never re-prefixed. */
  protected isSignedPoster(image: ImageConfig): boolean {
    return this.urlOf(image).startsWith('https://');
  }

  protected open(image: ImageConfig): void {
    if (this.interactive()) this.imageClicked.emit(image);
  }

  /**
   * The accessible name of a tile: «Bild 3 von 24, Hafen von Bergen, ❤ 2». The position tells pictures with the same
   * alt text apart. Never the label: in the travel journal it is the photo's key.
   */
  protected nameOf(image: ImageConfig, index: number): string {
    const kind = image.type === ImageType.Video ? this.i18n.video()
      : image.type > ImageType.StreamingVideo ? this.i18n.file() : this.i18n.image();
    return [fill(kind, { n: index + 1, total: this.images().length }), image.altText?.trim(), this.badgeOf(image)]
      .filter(Boolean).join(', ');
  }

  protected badgeOf(image: ImageConfig): string | undefined {
    return badgeFor(this.imageBadges(), image.label);
  }

  /** the ready address of the small version (no imgix path), own keys only like the badges */
  protected thumbOf(image: ImageConfig): string | undefined {
    const thumbUrls = this.thumbUrls();
    return Object.hasOwn(thumbUrls, image.label) ? thumbUrls[image.label] || undefined : undefined;
  }

  protected posterStyle(image: ImageConfig): BackgroundStyle {
    return getPosterStyle(this.urlOf(image));
  }

  protected backgroundStyle(image: ImageConfig): BackgroundStyle {
    return getBackgroundStyle(this.imgixBaseUrl(), this.imageStyle(), this.urlOf(image), image);
  }

  /** Der Wartezustand kommt als Feld von toImageConfig (Task 6) — das Grid leitet ihn nicht
   *  aus dem Pfad ab, weil ein String-Test auf '/renderings/' bei der ersten Pfadänderung
   *  still falsch würde. */
  protected isPending(image: ImageConfig): boolean {
    return image.pending === true;
  }
}
