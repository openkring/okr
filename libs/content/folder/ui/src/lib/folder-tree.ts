import { Component, input, output } from '@angular/core';
import { IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { FolderTreeRow } from '@okr/content-folder-util';

/**
 * The file browser's sidebar (spec 1.189 §3.4, the Finder's «Seitenleiste»): the folder tree as
 * indented rows, the current folder marked. Presentational: the rows come from
 * `buildFolderTreeRows`, a selection is emitted as the folder okey — or `rootKey` for the leading
 * root row when `rootLabel` is set.
 */
@Component({
  selector: 'okr-folder-tree',
  standalone: true,
  imports: [SvgIconPipe, IonList, IonItem, IonLabel, IonIcon],
  styles: [`
    ion-item { --min-height: 34px; font-size: 0.875rem; cursor: pointer; }
    ion-item.selected { --background: var(--ion-color-light); font-weight: 500; }
    ion-icon { font-size: 18px; margin-inline-end: 8px; }
    ion-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  `],
  template: `
    <ion-list lines="none">
      @if(rootLabel()) {
        <ion-item [detail]="false" [class.selected]="selectedKey() === rootKey()" (click)="folderSelected.emit(rootKey())">
          <ion-icon src="{{ 'folder-open' | svgIcon }}" />
          <ion-label>{{ rootLabel() }}</ion-label>
        </ion-item>
      }
      @for(row of rows(); track row.folder.okey) {
        <ion-item [detail]="false" [class.selected]="selectedKey() === row.folder.okey"
          [style.--padding-start]="indent(row.depth)" (click)="folderSelected.emit(row.folder.okey)">
          <ion-icon src="{{ 'folder' | svgIcon }}" />
          <ion-label>{{ row.folder.title || row.folder.name }}</ion-label>
        </ion-item>
      }
    </ion-list>
  `
})
export class FolderTree {
  public readonly rows = input.required<FolderTreeRow[]>();
  /** okey of the folder on screen ('' = none) */
  public readonly selectedKey = input('');
  /** label of a leading root row; '' = no root row */
  public readonly rootLabel = input('');
  /** the key the root row emits and is selected by */
  public readonly rootKey = input('root');
  public readonly folderSelected = output<string>();

  /** default start padding plus one step per level (the root row, when shown, is level 0) */
  protected indent(depth: number): string {
    return `${16 + (depth + (this.rootLabel() ? 1 : 0)) * 16}px`;
  }
}
