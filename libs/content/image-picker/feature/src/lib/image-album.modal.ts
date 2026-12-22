import { Component, inject, input, OnInit } from '@angular/core';
import { IonContent, IonSearchbar, IonSegment, IonSegmentButton, IonToolbar, ModalController } from '@ionic/angular';

import { ChangeConfirmation, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { ImageConfig } from '@okr/shared-models';
import { ImageAudience } from '@okr/shared-util-core';

import { AlbumIconGrid } from './album-icon-grid';
import { AlbumImagesGrid } from './album-images-grid';
import { AlbumSubjectList } from './album-subject-list';
import { ImageAlbumStore } from './image-album.store';

/**
 * Picker: choose an existing image instead of uploading one (spec 1.200). A person's or organisation's
 * avatar, an icon, or an image from the tenant's album. Dismisses with the chosen ImageConfig[]
 * (role `confirm`); lazy — only ever reached through `await import('./image-album.modal')`.
 */
@Component({
  selector: 'okr-image-album-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, IonToolbar, IonSegment, IonSegmentButton, IonSearchbar, IonContent,
    AlbumSubjectList, AlbumIconGrid, AlbumImagesGrid,
  ],
  providers: [ImageAlbumStore],
  template: `
    <okr-header [i18n]="{ title: store.i18n.album_title() }" [isModal]="true" />
    @if (store.multiple() && store.checked().length > 0) {
      <okr-change-confirmation [i18n]="{ cancel: store.i18n.cancel(), save: store.i18n.album_add() }"
        (saveClicked)="add()" (cancelClicked)="store.clearChecked()" />
    }
    <ion-toolbar color="light">
      <ion-segment [value]="store.tab()" (ionChange)="store.setTab($any($event).detail.value)">
        <ion-segment-button value="person">{{ store.i18n.tab_person() }}</ion-segment-button>
        <ion-segment-button value="logo">{{ store.i18n.tab_logo() }}</ion-segment-button>
        <ion-segment-button value="icon">{{ store.i18n.tab_icon() }}</ion-segment-button>
        <ion-segment-button value="images">{{ store.i18n.tab_images() }}</ion-segment-button>
      </ion-segment>
    </ion-toolbar>
    <ion-toolbar color="light">
      <ion-searchbar [debounce]="150" [placeholder]="store.i18n.album_search()" [value]="store.searchTerm()"
        (ionInput)="store.setSearchTerm($any($event).detail.value ?? '')" />
    </ion-toolbar>
    <ion-content>
      @switch (store.tab()) {
        @case ('person') { <okr-album-subject-list modelType="person" (picked)="choose($event)" /> }
        @case ('logo') { <okr-album-subject-list modelType="org" (picked)="choose($event)" /> }
        @case ('icon') { <okr-album-icon-grid (picked)="choose($event)" /> }
        @case ('images') { <okr-album-images-grid (picked)="choose($event)" /> }
      }
    </ion-content>
  `,
})
export class ImageAlbumModal implements OnInit {
  protected readonly store = inject(ImageAlbumStore);
  private readonly modalController = inject(ModalController);

  public readonly multiple = input(false);
  public readonly audience = input<ImageAudience>('public');
  /** the most images a multiple pick may check; undefined = no limit */
  public readonly max = input<number | undefined>(undefined);

  public ngOnInit(): void {
    this.store.init(this.multiple(), this.audience(), this.max());
  }

  protected choose(images: ImageConfig[]): Promise<boolean> {
    return dismissOverlay(this.modalController, images, 'confirm');
  }

  protected add(): Promise<boolean> {
    return this.choose(this.store.checkedConfigs());
  }
}
