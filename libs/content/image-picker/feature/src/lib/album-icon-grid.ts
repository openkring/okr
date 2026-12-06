import { Component, effect, inject, OnInit, output } from '@angular/core';
import { IonCol, IonGrid, IonRow, IonSelect, IonSelectOption } from '@ionic/angular';

import { ICON_SETS, IconStore } from '@okr/cms-icon-feature';
import { iconImageConfig } from '@okr/content-image-picker-util';
import { ImageConfig } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ImgDirective, Spinner } from '@okr/shared-ui';
import { qualifyIconName } from '@okr/shared-util-core';

import { ImageAlbumStore } from './image-album.store';

/** The Icon tab of the album: the icon repository's grid with its set selector; a tap picks the icon. */
@Component({
  selector: 'okr-album-icon-grid',
  standalone: true,
  imports: [IonGrid, IonRow, IonCol, IonSelect, IonSelectOption, EmptyList, Spinner, ImgDirective, SvgIconPipe],
  providers: [IconStore],
  styles: [`
    .icon-tile { background: var(--ion-color-light); border-radius: 4px; padding: 12px; text-align: center; }
    .icon-tile img { width: 100%; aspect-ratio: 1; object-fit: contain; }
    .icon-tile p { font-size: 0.75rem; margin: 4px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `],
  template: `
    <ion-select aria-label="{{ store.i18n.tab_icon() }}" interface="popover" [value]="icons.selectedDir()" (ionChange)="icons.setSelectedDir($event.detail.value)">
      @for (set of iconSets; track set) { <ion-select-option [value]="set">{{ set }}</ion-select-option> }
    </ion-select>
    @if (icons.isLoading()) {
      <okr-spinner />
    } @else if (icons.filteredIcons().length === 0) {
      <okr-empty-list [message]="store.i18n.album_empty()" />
    } @else {
      <ion-grid>
        <ion-row>
          @for (icon of icons.filteredIcons(); track icon.name) {
            <ion-col size="4" size-md="3" size-xl="2" (click)="pick(icon.name)">
              <div class="icon-tile">
                <img okrImg [src]="icon.name | svgIcon:icon.type" [alt]="icon.name" />
                <p>{{ icon.name }}</p>
              </div>
            </ion-col>
          }
        </ion-row>
      </ion-grid>
    }
  `,
})
export class AlbumIconGrid implements OnInit {
  protected readonly store = inject(ImageAlbumStore);
  protected readonly icons = inject(IconStore);
  protected readonly iconSets = ICON_SETS;

  public readonly picked = output<ImageConfig[]>();

  constructor() {
    effect(() => this.icons.setSearchTerm(this.store.searchTerm()));
  }

  public ngOnInit(): void {
    this.icons.setSelectedDir('icons');
  }

  protected pick(iconName: string): void {
    this.picked.emit([iconImageConfig(qualifyIconName(iconName, this.icons.selectedDir()))]);
  }
}
