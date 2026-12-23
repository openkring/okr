import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import {
  ActionSheetController, IonButton, IonChip, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote, ViewWillLeave,
} from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasRole } from '@okr/shared-util-core';

import { DrawingCanvas, DrawingViewer } from '@okr/instruments-vectordraw-ui';

import { DrawingStore } from './drawing.store';

/** How often the page checks whether the periodic version is due (the check itself is `isVersionDue`). */
const DUE_CHECK_MS = 30 * 1000;

/**
 * Full-screen editor of one drawing (route `drawing/:drawingKey`, spec 1.239 §6/§7/§12). Checks the drawing's
 * rights itself: without `roleNeeded` nothing is shown; without `editRoleNeeded`, or offline, the current version
 * is shown read-only (offline from the copy of a pinned drawings folder, §12). An editor that loses its connection
 * stays open read-only — its unsaved strokes are kept in the local draft — and is editable again once online.
 * While editing, the content is autosaved as a local draft; a version is written on leave and after 5 minutes of
 * active editing. The version list restores an older version as a new current one.
 */
@Component({
  selector: 'okr-drawing-editor-page',
  standalone: true,
  imports: [
    DatePipe, SvgIconPipe, Header, Spinner, EmptyList, DrawingCanvas, DrawingViewer,
    IonContent, IonList, IonItem, IonLabel, IonButton, IonIcon, IonNote, IonChip,
  ],
  providers: [DrawingStore],
  styles: [`
    .editor { display: flex; flex-direction: column; height: 100%; }
    .editor okr-drawing-canvas { flex: 1 1 auto; min-height: 0; }
    .versions { flex: 0 0 auto; max-height: 40%; overflow-y: auto; margin: 0; }
    .hint { flex: 0 0 auto; padding: 8px 16px; }
    .viewer { padding: 8px; }
  `],
  template: `
    <okr-header [i18n]="{ title: title() }" [actionIcon]="canView() && (hasContent() || isEditing()) ? 'ellipsis-vertical' : ''"
      [actionTitle]="store.i18n.editor_menu()" (actionClicked)="showActions()" />
    <ion-content [scrollY]="!isEditing()">
      @if (isLoading()) {
        <okr-spinner />
      } @else if (!drawing()) {
        <okr-empty-list [message]="store.i18n.editor_notFound()" />
      } @else if (!canView()) {
        <okr-empty-list [message]="store.i18n.editor_noAccess()" />
      } @else if (store.loadError()) {
        <okr-empty-list [message]="store.i18n.editor_loadError()" />
      } @else {
        <div class="editor">
          @if (showVersions()) {
            <ion-list class="versions" lines="inset">
              @for (version of store.versions(); track version.okey; let first = $first) {
                <ion-item>
                  <ion-label>
                    {{ version.version | date:'dd.MM.yyyy HH:mm' }}
                    <p>{{ version.authorName }}</p>
                  </ion-label>
                  @if (first) {
                    <ion-chip slot="end" color="primary">{{ store.i18n.editor_current() }}</ion-chip>
                  } @else if (isEditing() && canWrite()) {
                    <ion-button slot="end" fill="clear" [disabled]="store.busy()" (click)="store.restore(version.okey)">
                      <ion-icon slot="start" src="{{ 'reload' | svgIcon }}" />
                      {{ store.i18n.editor_restore() }}
                    </ion-button>
                  }
                </ion-item>
              } @empty {
                <ion-item><ion-label>{{ store.i18n.editor_noVersions() }}</ion-label></ion-item>
              }
            </ion-list>
          }
          @if (hint(); as hint) {
            <ion-note class="hint">{{ hint }}</ion-note>
          }
          @if (isEditing()) {
            @if (store.current(); as current) {
              <okr-drawing-canvas [drawing]="current" [mode]="canWrite() ? 'edit' : 'view'" [i18n]="store.uiI18n" (drawingChange)="store.onDrawingChange($event)"
                (imageRequest)="store.pickImage()" (filesImport)="store.importFiles($event)" (loaded)="store.importPending()" />
            } @else {
              <okr-spinner />
            }
          } @else if (store.svgUrl()) {
            <div class="viewer"><okr-drawing-viewer [svgUrl]="store.svgUrl()" [documentKey]="drawing()?.documentKey" [svgPath]="store.svgPath()" [canEdit]="false" [i18n]="store.uiI18n" /></div>
          } @else if (store.loadedKey()) {
            <okr-empty-list [message]="store.i18n.editor_emptyDrawing()" />
          } @else {
            <okr-spinner />
          }
        </div>
      }
    </ion-content>
  `,
})
export class DrawingEditorPage implements ViewWillLeave {
  protected readonly store = inject(DrawingStore);
  private readonly canvas = viewChild(DrawingCanvas);
  private readonly actionSheetController = inject(ActionSheetController);

  // inputs
  public readonly drawingKey = input<string>();   // route :drawingKey (undefined when unbound)

  protected readonly drawing = computed(() => this.store.drawing());
  protected readonly isLoading = computed(() => this.store.isDrawingLoading() && !this.drawing());
  protected readonly canView = computed(() => this.store.canView());
  protected readonly title = computed(() => this.drawing()?.name || this.store.i18n.editor_title());
  protected readonly hasContent = computed(() => !!this.drawing()?.documentKey);
  protected readonly showVersions = signal(false);

  // online state: offline the editor opens read-only (§12); an editor already open stays open read-only and keeps a draft
  protected readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  /** changes may be made and written: online, not an unreconciled offline copy, not reloading after a stale save (R24) */
  protected readonly canWrite = computed(() => this.online() && this.store.writable());
  private readonly editingStarted = signal(false);
  protected readonly isEditing = computed(() => this.canView() && this.store.canEdit() && (this.online() || this.editingStarted()));
  protected readonly hint = computed(() => {
    if (!this.drawing() || !this.canView()) return '';
    if (!this.store.canEdit()) return this.store.i18n.editor_readOnly();
    if (!this.canWrite()) return this.store.i18n.editor_offline();
    return '';
  });

  public constructor() {
    effect(() => this.store.setDrawingKey(this.drawingKey() ?? ''));

    // load the content once per drawing — not again when a save moves the version pointer
    effect(() => {
      const drawing = this.drawing();
      if (!drawing || !this.canView()) return;
      untracked(() => void this.store.loadCurrent());
    });

    effect(() => {
      const canvas = this.canvas();
      this.store.attachCanvas(canvas);
      if (canvas) untracked(() => this.editingStarted.set(true));
    });

    const onOnline = (): void => {
      this.online.set(true);
      // load what failed offline and reconcile an offline copy with the server, then write what the draft kept
      void this.store.reconnect().then(() => this.store.save());
    };
    const onOffline = (): void => {
      this.canvas()?.flush();        // the pending change goes to the draft before the canvas turns read-only
      this.online.set(false);
    };
    // a wake from sleep can deliver 'offline' but never the matching 'online' (OfflineNoticeService): re-check on
    // return to the foreground, and reconcile a copy loaded during a short outage while online
    const onForeground = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      const now = typeof navigator === 'undefined' ? true : navigator.onLine;
      if (now && (!this.online() || !this.store.writable() || this.store.loadError())) onOnline();
      else if (!now && this.online()) onOffline();
    };
    const onPageHide = (): void => { this.canvas()?.flush(); };   // emits the pending change → draft
    const dueTimer = setInterval(() => void this.store.saveIfDue(), DUE_CHECK_MS);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onForeground);
      document.addEventListener('visibilitychange', onForeground);
    }
    inject(DestroyRef).onDestroy(() => {
      clearInterval(dueTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('pageshow', onForeground);
        document.removeEventListener('visibilitychange', onForeground);
      }
      this.store.leaveEditor();
      this.store.attachCanvas(undefined);
    });
  }

  public ionViewWillEnter(): void {
    this.store.enterEditor();
  }

  /** Leaving the editor writes a version (flush first, inside save) while the canvas still exists. */
  public ionViewWillLeave(): void {
    this.store.leaveEditor();
    void this.store.save();
  }

  /** The header menu: versions, import (while editing) and the downloads (PNG only from the open canvas; PDF from the function). */
  protected async showActions(): Promise<void> {
    const drawing = this.drawing();
    if (!drawing) return;
    const i18n = this.store.i18n;
    const imgix = this.store.imgixBaseUrl();
    const editing = this.isEditing() && !!this.canvas();
    const writable = this.canWrite();
    const options = createActionSheetOptions(i18n.editor_menu());
    if (this.hasContent()) {
      options.buttons.push(createActionSheetButton('versions', this.showVersions() ? i18n.editor_hideVersions() : i18n.editor_showVersions(), imgix, 'list'));
    }
    if (editing && writable && this.store.filePicker) options.buttons.push(createActionSheetButton('import', i18n.import_file(), imgix, 'upload'));
    if (writable && this.store.filePicker && hasRole('contentAdmin', this.store.currentUser())) {
      options.buttons.push(createActionSheetButton('importNew', i18n.import_asNew(), imgix, 'upload'));
    }
    if (editing || this.hasContent()) {
      options.buttons.push(createActionSheetButton('export.svg', i18n.export_svg(), imgix, 'download'));
      options.buttons.push(createActionSheetButton('export.native', i18n.export_native(), imgix, 'download'));
      options.buttons.push(createActionSheetButton('export.pdf', i18n.export_pdf(), imgix, 'download'));
    }
    if (editing) options.buttons.push(createActionSheetButton('export.png', i18n.export_png(), imgix, 'download'));
    options.buttons.push(createActionSheetButton('cancel', i18n.cancel(), imgix, 'cancel'));

    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    switch (data?.action) {
      case 'versions': await this.toggleVersions(); break;
      case 'import': await this.store.pickImport(); break;
      case 'importNew': await this.store.importAsNew(); break;
      case 'export.svg': await this.store.exportDrawing(drawing, 'svg'); break;
      case 'export.native': await this.store.exportDrawing(drawing, 'native'); break;
      case 'export.png': await this.store.exportDrawing(drawing, 'png'); break;
      case 'export.pdf': await this.store.exportDrawing(drawing, 'pdf'); break;
    }
  }

  protected async toggleVersions(): Promise<void> {
    const show = !this.showVersions();
    this.showVersions.set(show);
    if (show) await this.store.loadVersions();
  }
}
