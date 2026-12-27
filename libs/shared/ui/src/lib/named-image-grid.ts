import { Component, inject, input, output } from '@angular/core';

import { IMAGE_REF_RESOLVER, displayImageUrl } from '@okr/shared-config';
import { ImageConfig } from '@okr/shared-models';
import { getImgixUrl, isDirectImageUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';

/** a 4:3 crop, sharp on a phone's half-width tile and on a quarter of a large screen */
const TILE_PARAMS = 'auto=format,compress&fit=crop&crop=entropy&w=600&h=450';

/** The tile-sized version, also of a full imgix address with a size of its own (the travel journal's guests get those). */
export function tileImageUrl(url: string, imgixBaseUrl: string): string {
  if (imgixBaseUrl && url.startsWith(`${imgixBaseUrl}/`)) return `${url.split('?')[0]}?${TILE_PARAMS}`;
  return isDirectImageUrl(url) ? url : toAbsoluteImageUrl(getImgixUrl(url, TILE_PARAMS), imgixBaseUrl);
}

/**
 * Thumbnails with the name of the picture written over them: `label` in bold, `overlay` below it.
 * Presentation only, like `okr-image-grid`: it emits the picked image, the host decides what happens.
 * The tiles load lazily, because such an album may hold a few hundred pictures.
 */
@Component({
  selector: 'okr-named-image-grid',
  standalone: true,
  styles: [`
    .tiles { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; padding: 6px; }
    @media (width >= 768px) { .tiles { grid-template-columns: repeat(3, 1fr); } }
    @media (width >= 1200px) { .tiles { grid-template-columns: repeat(4, 1fr); } }
    button {
      position: relative; display: block; width: 100%; aspect-ratio: 4 / 3; padding: 0px; border: 0px;
      border-radius: 6px; overflow: hidden; background: var(--ion-color-light); cursor: pointer; font: inherit;
    }
    button:focus-visible { outline: 3px solid var(--ion-color-primary); outline-offset: 2px; }
    img { display: block; width: 100%; height: 100%; object-fit: cover; }
    .names {
      position: absolute; left: 0px; right: 0px; bottom: 0px; padding: 24px 8px 8px 8px;
      color: #fff; text-align: left; line-height: 1.2; overflow-wrap: anywhere;
      text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8);
      background: linear-gradient(to top, rgba(0, 0, 0, 0.75), rgba(0, 0, 0, 0));
    }
    .names strong, .names span { display: block; }
    .names span { font-size: 0.8rem; }
  `],
  template: `
    <div class="tiles">
      @for (image of images(); track $index) {
        <button type="button" (click)="imageClicked.emit(image)">
          <img [src]="tileUrl(image)" [alt]="image.altText" loading="lazy" decoding="async" />
          <span class="names">
            <strong>{{ image.label }}</strong>
            @if (image.overlay) { <span>{{ image.overlay }}</span> }
          </span>
        </button>
      }
    </div>
  `
})
export class NamedImageGrid {
  private readonly imageRefResolver = inject(IMAGE_REF_RESOLVER, { optional: true });

  // inputs
  public images = input.required<ImageConfig[]>();
  public imgixBaseUrl = input.required<string>();

  // outputs
  public imageClicked = output<ImageConfig>();

  protected tileUrl(image: ImageConfig): string {
    return tileImageUrl(displayImageUrl(this.imageRefResolver, image.url), this.imgixBaseUrl());
  }
}
