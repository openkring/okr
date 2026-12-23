import { Component, computed, inject, Injector, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { IonButton, IonCard, IonCardContent, IonIcon } from '@ionic/angular';
import { catchError, map, of, switchMap } from 'rxjs';

import { heldRoles, vectorSectionCanEdit, vectorViewState } from '@okr/cms-section-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { DrawingModel, SectionModel, VectorSection } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { OptionalCardHeader } from '@okr/shared-ui';
import { AppNavigationService, navigateByUrl } from '@okr/shared-util-angular';

import { DrawingService, drawingSvgPath } from '@okr/instruments-vectordraw-data-access';
import { DRAWING_UI_I18N_KEYS, DrawingUiI18n, DrawingViewer } from '@okr/instruments-vectordraw-ui';
import { canViewDrawing } from '@okr/instruments-vectordraw-util';

import { SectionStore } from './section.store';

/** How high a `contain` drawing may get: the whole drawing stays on screen. */
const CONTAIN_MAX_HEIGHT_VH = 80;

/**
 * A drawing on a page (spec 1.239 §8.1). Shows the current version's SVG rendition through `DrawingViewer` (an `<img>`,
 * never inline markup, never Fabric). «Bearbeiten» opens the drawing editor page for users with the section's **and**
 * the drawing's `editRoleNeeded`; the editor owns drafts, versions and the leave save. With `allowDownload` viewers may
 * download the drawing as SVG or PDF — through the drawing store, which cleans the stored file first (never the stored URL).
 *
 * Loaded on demand by `VectorSectionHost`: never import this file statically from eager code (lazy-loading skill).
 */
@Component({
  selector: 'okr-vector-section',
  standalone: true,
  imports: [DrawingViewer, OptionalCardHeader, SvgIconPipe, IonCard, IonCardContent, IonButton, IonIcon],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    .frame { margin: 0 auto; }
    .note { color: var(--ion-color-medium); padding: 16px 0; }
    .actions { display: flex; justify-content: flex-end; }
  `],
  template: `
    @let section = vectorSection();
    <ion-card>
      <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="section.title" [subTitle]="section.subTitle" />
      <ion-card-content>
        @switch (viewState()) {
          @case ('missing') {
            <!-- also for a viewer who may not see the drawing: the same text, so its name never shows -->
            @if (loaded()) { <p class="note">{{ store.i18n.vector_missing() }}</p> }
          }
          @case ('empty') {
            <okr-drawing-viewer svgUrl="" [canEdit]="canEdit()" [i18n]="uiI18n" (edit)="edit()" />
            <p class="note">{{ store.i18n.vector_empty() }}</p>
          }
          @case ('ready') {
            <div class="frame" [style.max-width]="frameMaxWidth()">
              <okr-drawing-viewer [svgUrl]="svgUrl()" [documentKey]="drawing()?.documentKey" [svgPath]="svgPath()" [canEdit]="canEdit()" [i18n]="uiI18n" (edit)="edit()" />
            </div>
            <!-- signed-in only: the download reads the version record and the stored file, both closed to visitors -->
            @if (section.properties?.allowDownload && currentUser()) {
              <div class="actions">
                <ion-button fill="clear" [disabled]="downloading()" (click)="download('svg')">
                  <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />
                  {{ store.i18n.vector_download() }}
                </ion-button>
                <ion-button fill="clear" [disabled]="downloading()" (click)="download('pdf')">
                  <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />
                  {{ store.i18n.vector_downloadPdf() }}
                </ion-button>
              </div>
            }
          }
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class VectorSectionComponent {
  protected readonly store = inject(SectionStore);
  private readonly appStore = inject(AppStore);
  private readonly drawingService = inject(DrawingService);
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly injector = inject(Injector);
  protected readonly uiI18n = inject(I18nService).translateAll(DRAWING_UI_I18N_KEYS) as DrawingUiI18n;

  // inputs
  public readonly section = input.required<SectionModel>();

  protected readonly vectorSection = computed(() => this.section() as VectorSection);
  private readonly drawingKey = computed(() => this.vectorSection().properties?.drawingKey ?? '');
  protected readonly currentUser = computed(() => this.appStore.currentUser());

  /** the drawing; undefined while loading, when absent, or when the rules deny the read (no `roleNeeded`) */
  private readonly drawingState = toSignal(toObservable(this.drawingKey).pipe(
    switchMap((key) => (key
      ? this.drawingService.read(key).pipe(catchError(() => of(undefined)))
      : of(undefined))),
    map((drawing) => ({ drawing })),
  ));
  /** the first answer arrived: the «nicht mehr verfügbar» text never flashes while the drawing loads */
  protected readonly loaded = computed(() => this.drawingState() !== undefined);
  protected readonly drawing = computed<DrawingModel | undefined>(() => this.drawingState()?.drawing);

  /** the rules hide a drawing without its roleNeeded; the client check (same rule) covers a cached copy after a role change */
  private readonly canView = computed(() => {
    const drawing = this.drawing();
    return canViewDrawing(drawing, this.currentUser());
  });
  protected readonly viewState = computed(() => vectorViewState(this.drawing(), this.canView()));

  /**
   * The current version's SVG through imgix. Its path follows from the drawing alone (`updatedAt` = the save time of
   * the current version, `drawingSvgPath`), so a visitor without an account — who may not read the version record —
   * sees it on a public page too (spec 1.239 §11.3). Built from this drawing's own key: never a path from elsewhere (R14).
   */
  protected readonly svgPath = computed(() => {
    const drawing = this.drawing();
    if (!drawing?.documentKey || !drawing.updatedAt) return '';
    return drawingSvgPath(this.appStore.tenantId(), drawing.okey, drawing.updatedAt);
  });
  protected readonly svgUrl = computed(() => this.svgPath() ? `${this.appStore.env.services.imgixBaseUrl}/${this.svgPath()}` : '');

  /** `contain`: as wide as fits CONTAIN_MAX_HEIGHT_VH of the screen height at the drawing's aspect ratio; `width`: no limit */
  protected readonly frameMaxWidth = computed(() => {
    const drawing = this.drawing();
    if (this.vectorSection().properties?.fit !== 'contain' || !drawing?.width || !drawing?.height) return null;
    return `calc(${CONTAIN_MAX_HEIGHT_VH}vh * ${drawing.width / drawing.height})`;
  });

  protected readonly canEdit = computed(() => {
    const drawing = this.drawing();
    return !!drawing && vectorSectionCanEdit(this.vectorSection(), drawing, heldRoles(this.currentUser()));
  });

  protected readonly downloading = signal(false);

  /** Opens the drawing editor page; its back button returns here (navigation skill). */
  protected async edit(): Promise<void> {
    const drawing = this.drawing();
    if (!drawing || !this.canEdit()) return;
    const url = `/drawing/${drawing.okey}`;
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(url);
    await navigateByUrl(this.router, url);
  }

  /**
   * Downloads the drawing through the drawing store: as SVG (version check, cleaned like an import — S10) or as PDF
   * (printed by `generateDocument`, which checks the rights itself — spec 1.239 §9.3).
   * The drawing feature is loaded only now: it has no business in the page's chunk.
   */
  protected async download(format: 'svg' | 'pdf'): Promise<void> {
    const drawing = this.drawing();
    if (!drawing || !this.currentUser() || this.downloading()) return;
    this.downloading.set(true);
    try {
      const { DrawingStore } = await import('@okr/instruments-vectordraw-feature');
      const injector = Injector.create({ providers: [DrawingStore], parent: this.injector });
      try {
        await injector.get(DrawingStore).exportDrawing(drawing, format);
      } finally {
        injector.destroy();
      }
    } finally {
      this.downloading.set(false);
    }
  }
}
