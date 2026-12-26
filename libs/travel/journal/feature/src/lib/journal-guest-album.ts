import { Component, computed, effect, inject, input } from '@angular/core';
import { ModalController } from '@ionic/angular';

import { AlbumSectionComponent } from '@okr/cms-section-feature';
import { ALBUM_SECTION_SHAPE, AlbumSection, IMAGE_STYLE_SHAPE, ImageConfig } from '@okr/shared-models';
import { showImageSlider } from '@okr/shared-ui';
import { GuestAlbumPhoto, guestAlbumImages, renewGuestImages } from '@okr/travel-journal-util';

/** A grid without a name: the album section takes a name for the key of a folder and would read it. */
const GRID: AlbumSection = { ...ALBUM_SECTION_SHAPE, name: '' };

/** All photos of the journey for a guest (spec 1.243): small versions in the grid, a tap opens the large ones from there. */
@Component({
  selector: 'okr-journal-guest-album',
  imports: [AlbumSectionComponent],
  styles: [`:host { display: block; max-width: 1200px; margin: 0 auto; padding: 8px; }`],
  template: `
    <okr-album-section [section]="grid" [explicitImages]="album().images" [thumbUrls]="album().thumbUrls" [showStyleSelect]="false"
      [emitImageClicks]="true" (imageSelected)="show($event)" />
  `,
})
export class JournalGuestAlbum {
  private readonly modalController = inject(ModalController);

  public readonly photos = input.required<GuestAlbumPhoto[]>();

  protected readonly grid = GRID;
  protected readonly album = computed(() => guestAlbumImages(this.photos()));

  /** The images of the open slider: a list of its own, given new addresses when the view was loaded again. */
  private inSlider: ImageConfig[] = [];

  public constructor() {
    effect(() => renewGuestImages(this.inSlider, this.photos()));
  }

  protected async show(image: ImageConfig): Promise<void> {
    const images = this.album().images.map((i) => ({ ...i }));
    this.inSlider = images;
    await showImageSlider(this.modalController, images, { ...IMAGE_STYLE_SHAPE }, Math.max(0, images.findIndex((i) => i.label === image.label)));
  }
}
