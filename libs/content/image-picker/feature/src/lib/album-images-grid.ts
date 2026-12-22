import { Component, inject, output } from '@angular/core';
import { IonCheckbox, IonCol, IonGrid, IonInfiniteScroll, IonInfiniteScrollContent, IonRow } from '@ionic/angular';

import { ENV } from '@okr/shared-config';
import { albumImageConfig } from '@okr/content-image-picker-util';
import { DocumentModel, ImageConfig } from '@okr/shared-models';
import { EmptyList, ImgDirective, Spinner } from '@okr/shared-ui';
import { getImgixUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';

import { ImageAlbumStore } from './image-album.store';

const THUMBNAIL_PARAMS = 'w=240&h=240&fit=crop&auto=compress,format';

/**
 * The Bilder tab of the album: the tenant's uploaded images, newest first, 60 more per scroll step.
 * Single mode picks on tap; multiple mode toggles a check (the modal's change-confirmation adds them).
 */
@Component({
  selector: 'okr-album-images-grid',
  standalone: true,
  imports: [IonGrid, IonRow, IonCol, IonCheckbox, IonInfiniteScroll, IonInfiniteScrollContent, EmptyList, Spinner, ImgDirective],
  styles: [`
    .tile { position: relative; width: 100%; padding-bottom: 100%; overflow: hidden; border-radius: 4px; background: var(--ion-color-light); }
    .tile img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .tile ion-checkbox { position: absolute; top: 4px; right: 4px; }
  `],
  template: `
    @if (store.isLoading()) {
      <okr-spinner />
    } @else if (store.albumDocuments().length === 0) {
      <okr-empty-list [message]="store.i18n.album_empty()" />
    } @else {
      <ion-grid>
        <ion-row>
          @for (doc of store.visibleDocuments(); track doc.okey) {
            <ion-col size="4" size-md="3" size-xl="2">
              <div class="tile" (click)="tap(doc)">
                <img okrImg [src]="thumbnail(doc)" [alt]="doc.title || doc.okey" />
                @if (store.multiple()) {
                  <ion-checkbox [checked]="store.checked().includes(doc.okey)" [disabled]="isLocked(doc)" aria-label="{{ doc.title || doc.okey }}" />
                }
              </div>
            </ion-col>
          }
        </ion-row>
      </ion-grid>
      <ion-infinite-scroll [disabled]="!store.hasMore()" (ionInfinite)="more($event)">
        <ion-infinite-scroll-content />
      </ion-infinite-scroll>
    }
  `,
})
export class AlbumImagesGrid {
  protected readonly store = inject(ImageAlbumStore);
  private readonly env = inject(ENV);

  public readonly picked = output<ImageConfig[]>();

  protected thumbnail(doc: DocumentModel): string {
    return toAbsoluteImageUrl(getImgixUrl(doc.fullPath, THUMBNAIL_PARAMS), this.env.services.imgixBaseUrl);
  }

  /** a further image cannot be checked once `max` are checked */
  protected isLocked(doc: DocumentModel): boolean {
    return this.store.multiple() && this.store.isFull() && !this.store.checked().includes(doc.okey);
  }

  protected tap(doc: DocumentModel): void {
    if (this.store.multiple()) this.store.toggle(doc.okey);
    else this.picked.emit([albumImageConfig(doc)]);
  }

  protected more(event: Event): void {
    this.store.showMore();
    void (event.target as HTMLIonInfiniteScrollElement).complete();
  }
}
