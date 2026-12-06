import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList } from '@angular/cdk/drag-drop';
import { DOCUMENT } from '@angular/common';
import { ChangeDetectorRef, Component, computed, inject, input, linkedSignal, model, output } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { map, switchMap } from 'rxjs/operators';
import { IonIcon, ToastController } from '@ionic/angular';

import { MenuItemModel } from '@okr/shared-models';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList } from '@okr/shared-ui';
import { error, showToast, VersionCheckService } from '@okr/shared-util-angular';
import { expandMenuTokens, resolveMenuLabelKey } from '@okr/cms-menu-util';
import { MenuItemsStore, MenuStore } from '@okr/cms-menu-feature';
import {
  AppSitemapRow, buildAppSitemapRows, buildWebSitemapRows, resolveDrop, rowIcon, SitemapDrop, SitemapTarget,
  visibleRows, webIcon, WebSitemapRow, websiteUrl,
} from '@okr/cms-website-util';

import { WebsiteSitemapStore } from './website-sitemap.store';

type TreeRow = AppSitemapRow | WebSitemapRow;

/** What one rendered line needs, computed once per change instead of per change-detection pass. */
interface TreeLine {
  row: TreeRow;
  icon: string;
  keyLine: string;
  /** app rows: the menu document whose label is translated by `SitemapAppLabel` */
  item?: MenuItemModel;
  /** website rows: the label as stored */
  label: string;
  isArchived: boolean;
  /** the row or an ancestor is deactivated: greyed */
  isGreyed: boolean;
  /** the row itself is deactivated: shows the «(deaktiviert)» suffix */
  isDisabled: boolean;
  hasChevron: boolean;
  isOpen: boolean;
}

/**
 * The open rows per tenant and target, kept for the session (spec 1.201 §5.2): leaving the sitemap
 * and coming back restores the accordions.
 */
const OPEN_BY_TARGET = new Map<string, ReadonlySet<string>>();

function isAppRow(row: TreeRow): row is AppSitemapRow {
  return 'item' in row;
}

/** The translated label of an app menu row, expanded like the live menu (same pipeline as `MenuTreeItem`). */
@Component({
  selector: 'okr-sitemap-app-label',
  standalone: true,
  template: `{{ label() || item().name }}`,
})
export class SitemapAppLabel {
  private readonly i18nService = inject(I18nService);
  private readonly versionService = inject(VersionCheckService);
  private readonly appStore = inject(AppStore);

  public readonly item = input.required<MenuItemModel>();

  private readonly labelKey = computed(() =>
    resolveMenuLabelKey(this.item().label ?? '', { version: this.versionService.getCurrentVersion() }));

  protected readonly label = toSignal(
    toObservable(this.labelKey).pipe(
      switchMap(key => key ? this.i18nService.translate(key) : [''] as string[]),
      map(text => expandMenuTokens(text, {
        version: this.versionService.getCurrentVersion(),
        tenantId: this.appStore.tenantId(),
        appDomain: this.appStore.appConfig()?.appDomain,
      }).trim()),
    ),
    { initialValue: '' }
  );
}

/**
 * The sitemap tree of one target (spec 1.201 §5, §7): the app menu below `main_<tenantId>` or the website
 * navigation, as one flat list of the rows whose ancestors are open. Every draggable row moves by drag and drop
 * across the whole tree (`resolveDrop`): within its parent it is a reorder, into another parent a move. A
 * container is collapsed while it is dragged, so its subtree travels with it. The collapse happens when the handle
 * is pressed, before the CDK measures the rows, and the drop is resolved against the rows the CDK indexed.
 * The host provides `WebsiteSitemapStore` (with its site id set) and shows the selected row in the detail view.
 */
@Component({
  selector: 'okr-sitemap-tree',
  standalone: true,
  imports: [CdkDropList, CdkDrag, CdkDragHandle, SvgIconPipe, IonIcon, EmptyList, SitemapAppLabel],
  styles: [`
    .row {
      display: flex; align-items: center; gap: 8px; min-height: 48px; padding-right: 12px;
      border-bottom: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff);
      cursor: pointer;
    }
    .row.selected { background: var(--ion-color-light); }
    .row.archived, .row.disabled { opacity: 0.5; }
    .handle { cursor: grab; font-size: 1.2rem; color: var(--ion-color-medium); flex: none; }
    .handle-space { width: 1.2rem; flex: none; }
    .chevron {
      display: flex; align-items: center; justify-content: center; width: 28px; height: 28px; flex: none;
      padding: 0; border: none; background: transparent; color: inherit; cursor: pointer;
    }
    .chevron-space { width: 28px; flex: none; }
    .row-icon { font-size: 1.2rem; flex: none; }
    .text { display: flex; flex-direction: column; min-width: 0; }
    .row-key { font-size: 0.75rem; color: var(--ion-color-medium); }
    .row-key, .row-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .cdk-drag-preview { box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2); }
    .cdk-drag-placeholder { opacity: 0.3; }
    .cdk-drop-list-dragging .row:not(.cdk-drag-placeholder) { transition: transform 200ms ease; }
  `],
  template: `
    @if (lines().length === 0) {
      <okr-empty-list [message]="websiteStore.i18n.sitemap_empty()" />
    } @else {
      <div cdkDropList (cdkDropListDropped)="onDrop($event)">
        @for (line of lines(); track line.row.id) {
          <div class="row" cdkDrag [cdkDragData]="line.row" [cdkDragDisabled]="!editable() || !line.row.isDraggable"
            [class.selected]="selectedId() === line.row.id" [class.archived]="line.isArchived" [class.disabled]="line.isGreyed"
            [style.padding-left.px]="8 + line.row.depth * 20"
            (cdkDragStarted)="onDragStarted(line.row)" (click)="select(line.row)">
            @if (editable() && line.row.isDraggable) {
              <ion-icon cdkDragHandle class="handle" src="{{ 'reorder-four' | svgIcon }}"
                (pointerdown)="onHandlePressed(line.row)" (click)="$event.stopPropagation()" />
            } @else {
              <span class="handle-space"></span>
            }
            @if (line.hasChevron) {
              <button type="button" class="chevron" (click)="toggle(line.row.id); $event.stopPropagation()">
                <ion-icon src="{{ (line.isOpen ? 'chevron-down' : 'chevron-forward') | svgIcon }}" />
              </button>
            } @else {
              <span class="chevron-space"></span>
            }
            <ion-icon class="row-icon" src="{{ line.icon | svgIcon }}" />
            <div class="text">
              <span class="row-key">{{ line.keyLine }}</span>
              <span class="row-label">
                @if (line.item) {
                  <okr-sitemap-app-label [item]="line.item" />@if (line.isDisabled) { {{ websiteStore.i18n.row_disabled() }}}
                } @else {
                  {{ line.label }}@if (line.isArchived) { ({{ websiteStore.i18n.row_archived() }})}@if (line.isDisabled) { {{ websiteStore.i18n.row_disabled() }}}
                }
              </span>
            </div>
          </div>
        }
      </div>
    }
  `,
})
export class SitemapTree {
  protected readonly websiteStore = inject(WebsiteSitemapStore);
  private readonly menuItemsStore = inject(MenuItemsStore);
  private readonly menuStore = inject(MenuStore);
  private readonly appStore = inject(AppStore);
  private readonly toastController = inject(ToastController);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly document = inject(DOCUMENT);

  // inputs
  public readonly target = input<SitemapTarget>('app');
  /** drag handles; the host passes the edit right of the target (app: contentAdmin, website: store.canEdit()) */
  public readonly editable = input(false);
  /** id (path) of the selected row */
  public readonly selectedId = model<string | null>(null);

  // outputs
  public readonly rowSelected = output<AppSitemapRow | WebSitemapRow>();

  // derived
  /** the app root row: always open, never collapsible */
  private readonly rootName = computed(() => `main_${this.appStore.tenantId()}`);
  private readonly cacheKey = computed(() => `${this.appStore.tenantId()}:${this.target()}`);

  private readonly appRows = computed<AppSitemapRow[]>(() => {
    const items = this.menuItemsStore.menuItems() ?? [];
    const root = items.find(i => i.name === this.rootName());
    return root ? buildAppSitemapRows(root, items) : [];
  });

  private readonly webRows = computed<WebSitemapRow[]>(() =>
    buildWebSitemapRows(this.websiteStore.homeNode(), this.websiteStore.website()?.nav ?? []));

  protected readonly rows = computed<TreeRow[]>(() => this.target() === 'web' ? this.webRows() : this.appRows());

  // state: the ids the user opened (the app root is added in `effectiveOpen`)
  private readonly open = linkedSignal<string, ReadonlySet<string>>({
    source: this.cacheKey,
    computation: (key) => OPEN_BY_TARGET.get(key) ?? new Set<string>(),
  });
  /** a container collapsed for the duration of its drag; reopened after the drop */
  private collapsedForDrag: string | null = null;
  /** true between cdkDragStarted and the drop */
  private isDragging = false;

  private readonly effectiveOpen = computed<ReadonlySet<string>>(() => {
    const open = new Set(this.open());
    if (this.target() === 'app') open.add(this.rootName());
    return open;
  });

  private readonly visible = computed<TreeRow[]>(() => visibleRows(this.rows(), this.effectiveOpen()) as TreeRow[]);

  protected readonly lines = computed<TreeLine[]>(() => {
    const open = this.effectiveOpen();
    const rootId = this.target() === 'app' ? this.rootName() : null;
    return this.visible().map((row): TreeLine => {
      // an empty container gets a chevron too: only an open container accepts a drop as first child
      const hasChevron = row.isContainer && row.id !== rootId;
      if (isAppRow(row)) {
        return { row, icon: rowIcon(row.item), keyLine: row.key, item: row.item, label: '', isArchived: false, isGreyed: row.underDisabled, isDisabled: row.isDisabled, hasChevron, isOpen: open.has(row.id) };
      }
      return {
        row, icon: webIcon(row.node), keyLine: websiteUrl(row.node), label: row.node.label, isArchived: !!row.node.isArchived,
        isGreyed: row.underDisabled, isDisabled: row.hidden, hasChevron, isOpen: open.has(row.id),
      };
    });
  });

  /******************************* accordions *************************************** */
  public openAll(): void {
    this.setOpen(new Set(this.rows().filter(r => r.isContainer).map(r => r.id)));
  }

  public closeAll(): void {
    this.setOpen(new Set());
  }

  protected toggle(id: string): void {
    if (this.target() === 'app' && id === this.rootName()) return;
    const open = new Set(this.open());
    if (open.has(id)) open.delete(id);
    else open.add(id);
    this.setOpen(open);
  }

  private setOpen(open: ReadonlySet<string>): void {
    OPEN_BY_TARGET.set(this.cacheKey(), open);
    this.open.set(open);
  }

  /******************************* selection *************************************** */
  protected select(row: TreeRow): void {
    this.selectedId.set(row.id);
    this.rowSelected.emit(row);
  }

  /******************************* drag and drop *************************************** */
  /**
   * A dragged container hides its subtree, so the subtree travels with it and cannot be a drop target.
   * The collapse happens when the handle is pressed and is rendered at once: the CDK starts the drag only after
   * the pointer moved a few pixels and then measures an already collapsed list, so no row shifts under the
   * pointer during the drag. Released without a drag, the container opens again.
   */
  protected onHandlePressed(row: TreeRow): void {
    if (!this.collapse(row)) return;
    this.cdr.detectChanges();
    const listeners = new AbortController();
    const release = (): void => {
      listeners.abort();
      if (!this.isDragging) this.restoreCollapsed(); // after a drag, onDrop reopens it
    };
    for (const type of ['mouseup', 'touchend', 'touchcancel']) {
      this.document.addEventListener(type, release, { signal: listeners.signal });
    }
  }

  protected onDragStarted(row: TreeRow): void {
    this.isDragging = true;
    this.collapse(row); // normally done on pointerdown already
  }

  private collapse(row: TreeRow): boolean {
    if (!row.isContainer || !this.open().has(row.id)) return false;
    this.collapsedForDrag = row.id;
    const open = new Set(this.open());
    open.delete(row.id);
    this.open.set(open); // not cached: reopened after the drop
    return true;
  }

  protected async onDrop(ev: CdkDragDrop<unknown>): Promise<void> {
    // Resolve against the rows the CDK indexes refer to (its own item list in DOM order), never the signal list:
    // indexes and rows then agree whether or not the collapse was rendered before the drag.
    const visible = ev.container.getSortedItems().map(d => d.data as TreeRow);
    // a container whose children are listed counts as open (the subtree of a not yet collapsed drag)
    const open = new Set(this.effectiveOpen());
    for (const r of visible) if (r.parentId !== null) open.add(r.parentId);
    const rows = this.rows();
    const dragged = visible[ev.previousIndex];
    const drop = resolveDrop(visible, open, ev.previousIndex, ev.currentIndex);
    this.isDragging = false;
    this.restoreCollapsed();
    if (drop === 'refused') {
      await showToast(this.toastController, this.websiteStore.i18n.move_into_self());
      return;
    }
    if (!drop || !dragged) return;
    try {
      if (isAppRow(dragged)) await this.moveApp(rows as AppSitemapRow[], dragged, drop);
      else await this.moveWeb(rows as WebSitemapRow[], dragged, drop);
    } catch (e) {
      // the stores show the save error themselves
      error(undefined, `SitemapTree.onDrop: ${String(e)}`);
    }
  }

  private restoreCollapsed(): void {
    const id = this.collapsedForDrag;
    this.collapsedForDrag = null;
    if (id) this.setOpen(new Set(this.open()).add(id));
  }

  /** The draggable children of a parent row, in render order. */
  private childrenOf<T extends TreeRow>(rows: T[], parentId: string | null): T[] {
    return rows.filter(r => r.parentId === parentId && r.isDraggable);
  }

  private async moveApp(rows: AppSitemapRow[], dragged: AppSitemapRow, drop: SitemapDrop): Promise<void> {
    const byId = new Map(rows.map(r => [r.id, r]));
    // app top-level rows hang below the root row; a null parent can only mean the root
    const toParentId = drop.parentId ?? this.rootName();
    const fromParentRow = dragged.parentId === null ? undefined : byId.get(dragged.parentId);
    const toParentRow = byId.get(toParentId);
    if (!fromParentRow || !toParentRow) return;
    if (fromParentRow.item.name === toParentRow.item.name) {
      const siblings = this.childrenOf(rows, dragged.parentId);
      const from = siblings.findIndex(r => r.id === dragged.id);
      if (from < 0) return;
      await this.menuStore.reorderChildren(fromParentRow.item, siblings.map(r => r.key), from, drop.index);
    } else {
      const toVisibleNames = this.childrenOf(rows, toParentRow.id).map(r => r.key).filter(name => name !== dragged.key);
      await this.menuStore.moveChild(dragged.item, fromParentRow.item, toParentRow.item, toVisibleNames, drop.index);
    }
  }

  private async moveWeb(rows: WebSitemapRow[], dragged: WebSitemapRow, drop: SitemapDrop): Promise<void> {
    const byId = new Map(rows.map(r => [r.id, r]));
    const nodeIdOf = (rowId: string | null): string | null | undefined =>
      rowId === null ? null : byId.get(rowId)?.node.id;
    const fromParentNodeId = nodeIdOf(dragged.parentId);
    const toParentNodeId = nodeIdOf(drop.parentId);
    if (fromParentNodeId === undefined || toParentNodeId === undefined) return;
    if (fromParentNodeId === toParentNodeId) {
      const from = this.childrenOf(rows, dragged.parentId).findIndex(r => r.id === dragged.id);
      if (from < 0) return;
      await this.websiteStore.reorder(fromParentNodeId, from, drop.index);
    } else {
      await this.websiteStore.moveTo(dragged.node.id, toParentNodeId, drop.index);
    }
  }
}
