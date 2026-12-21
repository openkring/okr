import { Component, computed, input, output, signal } from '@angular/core';
import { IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { FolderTreeRow, initiallyCollapsed, visibleTreeRows } from '@okr/content-folder-util';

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
    .chevron { font-size: 16px; margin-inline-end: 2px; cursor: pointer; flex: 0 0 auto; }
    .offline-marker { font-size: 16px; margin-inline-end: 0; margin-inline-start: 4px; color: var(--ion-color-success); }
    .chevron-space { display: inline-block; width: 18px; flex: 0 0 auto; }
  `],
  template: `
    <ion-list lines="none">
      @if(rootLabel()) {
        <ion-item [detail]="false" [class.selected]="selectedKey() === rootKey()" (click)="folderSelected.emit(rootKey())">
          <ion-icon src="{{ 'folder-open' | svgIcon }}" />
          <ion-label>{{ rootLabel() }}</ion-label>
        </ion-item>
      }
      @for(row of visibleRows(); track row.folder.okey) {
        <ion-item [detail]="false" [class.selected]="selectedKey() === row.folder.okey"
          [style.--padding-start]="indent(row.depth)" (click)="folderSelected.emit(row.folder.okey)">
          @if(row.hasChildren) {
            <ion-icon class="chevron" role="button"
              [attr.aria-label]="isCollapsed(row.folder.okey) ? expandLabel() : collapseLabel()"
              [attr.aria-expanded]="!isCollapsed(row.folder.okey)"
              src="{{ (isCollapsed(row.folder.okey) ? 'chevron-forward' : 'chevron-down') | svgIcon }}"
              (click)="toggle($event, row.folder.okey)" />
          } @else {
            <span class="chevron-space"></span>
          }
          <ion-icon src="{{ 'folder' | svgIcon }}" />
          <ion-label>{{ row.folder.title || row.folder.name }}</ion-label>
          @if(offlineKeys().has(row.folder.okey)) {
            <!-- available offline (spec 1.237) -->
            <ion-icon class="offline-marker" slot="end" src="{{ 'checkmark' | svgIcon }}" />
          }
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
  /** aria labels of the chevrons, translated by the host */
  public readonly expandLabel = input('');
  public readonly collapseLabel = input('');
  /** okeys of the folders kept available offline (spec 1.237): they show a marker */
  public readonly offlineKeys = input<ReadonlySet<string>>(new Set());
  public readonly folderSelected = output<string>();

  /**
   * The folders collapsed by the user; undefined until the first chevron click, then every folder with
   * sub-folders starts collapsed except the path to the selected one (`initiallyCollapsed`).
   */
  private readonly userCollapsed = signal<ReadonlySet<string> | undefined>(undefined);
  /** the ancestors of the selected folder: always expanded, so the folder on screen is never hidden */
  private readonly selectedPath = computed(() => {
    const withChildren = this.rows().filter((row, i) => (this.rows()[i + 1]?.depth ?? -1) > row.depth).map(r => r.folder.okey);
    const collapsedWithoutSelection = initiallyCollapsed(this.rows(), '');
    const collapsedWithSelection = initiallyCollapsed(this.rows(), this.selectedKey());
    return new Set(withChildren.filter(k => collapsedWithoutSelection.has(k) && !collapsedWithSelection.has(k)));
  });
  private readonly collapsed = computed(() => {
    const base = this.userCollapsed() ?? initiallyCollapsed(this.rows(), this.selectedKey());
    const path = this.selectedPath();
    return new Set([...base].filter(k => !path.has(k)));
  });
  protected readonly visibleRows = computed(() => visibleTreeRows(this.rows(), this.collapsed()));

  protected isCollapsed(key: string): boolean {
    return this.collapsed().has(key);
  }

  /** a chevron click expands or collapses the folder — it does not open it */
  protected toggle(event: Event, key: string): void {
    event.stopPropagation();
    const next = new Set(this.collapsed());
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.userCollapsed.set(next);
  }

  /** default start padding plus one step per level (the root row, when shown, is level 0) */
  protected indent(depth: number): string {
    return `${16 + (depth + (this.rootLabel() ? 1 : 0)) * 16}px`;
  }
}
