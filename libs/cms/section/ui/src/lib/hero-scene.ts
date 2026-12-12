import { Component, computed, inject, input } from '@angular/core';

import { ENV, resolveImageUrl, IMAGE_REF_RESOLVER } from '@okr/shared-config';
import { IMAGE_STYLE_SHAPE, ImageConfig } from '@okr/shared-models';
import { Img } from '@okr/shared-ui';
import { toAbsoluteImageUrl } from '@okr/shared-util-core';

/**
 * The layers of a hero «Szene», stacked along the bottom edge of the positioned parent, back to front in list order.
 * Decoration only (aria-hidden); the colours belong to the parent. A layer is shown whole (contain), its bottom edge
 * on the parent's bottom edge, so layers that share an aspect ratio line up.
 */
@Component({
  selector: 'okr-hero-scene',
  standalone: true,
  imports: [Img],
  styles: [`
    :host { position: absolute; left: 0; right: 0; bottom: 0; display: block; pointer-events: none; z-index: 2; }
    .scene-layer { position: absolute; left: 0; bottom: 0; width: 100%; display: block; }
    .scene-layer:first-child { position: relative; }
    .scene-svg { width: 100%; height: auto; object-fit: contain; object-position: center bottom; display: block; }
    :host ::ng-deep .scene-layer img { object-fit: contain !important; object-position: center bottom !important; }
  `],
  template: `
    @for (layer of drawn(); track $index) {
      <div class="scene-layer" aria-hidden="true">
        @if (layer.svg) {
          <img class="scene-svg" [src]="layer.svg" alt="" />
        } @else {
          <okr-img [image]="layer.image" [imageStyle]="imageStyle" fit="contain" />
        }
      </div>
    }
  `
})
export class HeroScene {
  private readonly env = inject(ENV);
  private readonly resolver = inject(IMAGE_REF_RESOLVER, { optional: true });

  /** back first */
  public layers = input<ImageConfig[]>([]);

  protected readonly imageStyle = IMAGE_STYLE_SHAPE;

  /**
   * An svg layer is a plain img on its unconverted url: imgix would rasterise it (and drop its animation) and the
   * srcset widths would be pointless. Layers without a url are skipped. The first layer sizes the host box.
   */
  protected drawn = computed(() =>
    this.layers()
      .filter((image) => !!image?.url)
      .map((image) => {
        const url = resolveImageUrl(this.resolver, image.url);
        const svg = /\.svg(\?|#|$)/i.test(url) ? toAbsoluteImageUrl(url.includes('%') ? url : encodeURI(url), this.env.services.imgixBaseUrl) : '';
        return { image: { ...image, altText: '' }, svg };
      }));
}
