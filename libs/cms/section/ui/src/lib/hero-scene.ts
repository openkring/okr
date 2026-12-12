import { Component, computed, inject, input } from '@angular/core';

import { ENV, resolveImageUrl, IMAGE_REF_RESOLVER } from '@okr/shared-config';
import { IMAGE_STYLE_SHAPE, ImageConfig } from '@okr/shared-models';
import { Img } from '@okr/shared-ui';
import { toAbsoluteImageUrl } from '@okr/shared-util-core';

/** An svg layer (also with a query or hash) is drawn as a plain img on its unconverted url; anything else goes through imgix. */
export function heroSceneLayerSrc(url: string): { svg: boolean } {
  return { svg: /\.svg(\?|#|$)/i.test(url ?? '') };
}

/** The alt text a layer is read out with (spec §5.3); empty = decorative layer (aria-hidden). */
export function heroSceneLayerAlt(image: { altText?: string } | undefined): string {
  return (image?.altText ?? '').trim();
}

/** Keeps the layers that have a url (a layer without one is skipped). */
export function heroSceneDrawable<T extends { url?: string }>(layers: readonly T[]): T[] {
  return layers.filter((image) => !!image?.url);
}

/**
 * The layers of a hero «Szene», stacked along the bottom edge of the positioned parent, back to front in list order.
 * A layer with an alt text is read out, one without is decoration (aria-hidden); the colours belong to the parent. A layer is shown whole (contain), its bottom edge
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
    @media (prefers-reduced-motion: reduce) { .scene-layer:last-child:not(:first-child) { display: none; } }
    :host ::ng-deep .scene-layer img { object-fit: contain !important; object-position: center bottom !important; }
  `],
  template: `
    @for (layer of drawn(); track $index) {
      <div class="scene-layer" [attr.aria-hidden]="layer.alt ? null : 'true'">
        @if (layer.svg) {
          <img class="scene-svg" [src]="layer.svg" [alt]="layer.alt" />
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
    heroSceneDrawable(this.layers())
      .map((image) => {
        const url = resolveImageUrl(this.resolver, image.url);
        const svg = heroSceneLayerSrc(url).svg ? toAbsoluteImageUrl(url.includes('%') ? url : encodeURI(url), this.env.services.imgixBaseUrl) : '';
        return { image: { ...image, altText: heroSceneLayerAlt(image) }, svg, alt: heroSceneLayerAlt(image) };
      }));
}
