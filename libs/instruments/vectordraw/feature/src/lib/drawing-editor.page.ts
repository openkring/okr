import { DatePipe } from '@angular/common';
import { Component, computed, DestroyRef, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonChip, IonContent, IonIcon, IonItem, IonLabel, IonList, IonNote, ViewWillLeave } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, Header, Spinner } from '@okr/shared-ui';

import { DrawingCanvas, DrawingViewer } from '@okr/instruments-vectordraw-ui';

import { DrawingStore } from './drawing.store';

/** How often the page checks whether the periodic version is due (the check itself is `isVersionDue`). */
const DUE_CHECK_MS = 30 * 1000;

/**
 * Full-screen editor of one drawing (route `drawing/:drawingKey`, spec 1.239 §6/§7/§12). Checks the drawing's
 * rights itself: without `roleNeeded` nothing is shown; without `editRoleNeeded`, or offline, the current version
 * is shown read-only. While editing, the content is autosaved as a local draft; a version is written on leave
 * and after 5 minutes of active editing. The version list restores an older version as a new current one.
 */
@Component({
  selector: 'okr-drawing-editor-page',
  standalone: true,
  imports: [
    DatePipe, SvgIconPipe, Header, Spinner, EmptyList, DrawingCanvas, DrawingViewer,
    IonContent, IonList, IonItem, IonLabel, IonButton, IonIcon, IonNote, IonChip, IonCard, IonCardContent,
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
    <okr-header [i18n]="{ title: title() }" [actionIcon]="canView() && hasContent() ? 'list' : ''"
      [actionTitle]="store.i18n.editor_versions()" (actionClicked)="toggleVersions()" />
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
                  } @else if (isEditing()) {
                    <ion-button slot="end" fill="clear" [disabled]="store.saving()" (click)="store.restore(version.okey)">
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
              <okr-drawing-canvas [drawing]="current" mode="edit" [i18n]="store.uiI18n" (drawingChange)="store.onDrawingChange($event)" />
            } @else {
              <okr-spinner />
            }
          } @else if (store.svgUrl()) {
            <div class="viewer"><okr-drawing-viewer [svgUrl]="store.svgUrl()" [canEdit]="false" [i18n]="store.uiI18n" /></div>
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

  // inputs
  public readonly drawingKey = input<string>();   // route :drawingKey (undefined when unbound)

  protected readonly drawing = computed(() => this.store.drawing());
  protected readonly isLoading = computed(() => this.store.isDrawingLoading() && !this.drawing());
  protected readonly canView = computed(() => this.store.canView());
  protected readonly title = computed(() => this.drawing()?.name || this.store.i18n.editor_title());
  protected readonly hasContent = computed(() => !!this.drawing()?.documentKey);
  protected readonly showVersions = signal(false);

  // online state: offline the editor opens read-only (§12); an editor already open stays open and keeps a draft
  private readonly online = signal(typeof navigator === 'undefined' ? true : navigator.onLine);
  private readonly editingStarted = signal(false);
  protected readonly isEditing = computed(() => this.canView() && this.store.canEdit() && (this.online() || this.editingStarted()));
  protected readonly hint = computed(() => {
    if (!this.drawing() || !this.canView()) return '';
    if (!this.store.canEdit()) return this.store.i18n.editor_readOnly();
    if (!this.online()) return this.store.i18n.editor_offline();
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

    const onOnline = (): void => { this.online.set(true); void this.store.save(); };   // write what the draft kept
    const onOffline = (): void => this.online.set(false);
    const onPageHide = (): void => { this.canvas()?.flush(); };   // emits the pending change → draft
    const dueTimer = setInterval(() => void this.store.saveIfDue(), DUE_CHECK_MS);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener('pagehide', onPageHide);
    }
    inject(DestroyRef).onDestroy(() => {
      clearInterval(dueTimer);
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('pagehide', onPageHide);
      }
      this.store.attachCanvas(undefined);
    });
  }

  /** Leaving the editor writes a version (flush first, inside save) while the canvas still exists. */
  public ionViewWillLeave(): void {
    void this.store.save();
  }

  protected async toggleVersions(): Promise<void> {
    const show = !this.showVersions();
    this.showVersions.set(show);
    if (show) await this.store.loadVersions();
  }
}
