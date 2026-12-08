import { Component, computed, DestroyRef, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { Browser } from '@capacitor/browser';
import { IonButton, IonCard, IonCardContent, IonIcon, ModalController, ToastController } from '@ionic/angular';

import {
  effectiveLayout, imageMapColorVar, imageMapMarkerPx, imageMapRoute, isImageMapBrowseUrl, polygonPoints, withImageMapDefaults,
} from '@okr/cms-section-util';
import { ENV } from '@okr/shared-config';
import { ButtonAction, IMAGE_STYLE_SHAPE, ImageMapArea, ImageMapColumn, ImageMapSection } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective, OptionalCardHeader, showZoomedImage, Spinner } from '@okr/shared-ui';
import { downloadToBrowser, navigateByUrl } from '@okr/shared-util-angular';
import { getImgixUrl, toAbsoluteImageUrl } from '@okr/shared-util-core';

import { SectionStore } from './section.store';

const NARROW_QUERY = '(width < 768px)';

/**
 * An image with clickable areas and an optional reaction panel (spec 1.205 §5). The areas are drawn in an SVG over the image
 * (viewBox 0..100, so they scale with it); point areas are HTML markers that render an icon of the icon repository. One signal,
 * `active`, links map and panel both ways: hovering an area marks its table row, hovering a row marks its area.
 */
@Component({
  selector: 'okr-imagemap-section',
  standalone: true,
  imports: [ImgDirective, OptionalCardHeader, Spinner, SvgIconPipe, IonButton, IonCard, IonCardContent, IonIcon],
  styles: [`
    ion-card-content { padding: 0px; }
    ion-card { padding: 0px; margin: 0px; border: 0px; box-shadow: none !important; }
    .wrap { display: flex; gap: 16px; align-items: flex-start; }
    .wrap.below { flex-direction: column; }
    .wrap.below > * { width: 100%; }
    .map { position: relative; flex: none; line-height: 0; }
    .map img { width: 100%; height: auto; }
    .map svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .area { cursor: pointer; fill: var(--hl); fill-opacity: 0; stroke: var(--hl); stroke-opacity: 0; stroke-width: 2; vector-effect: non-scaling-stroke;
      transition: fill-opacity 0.15s ease, stroke-opacity 0.15s ease; outline: none; }
    .vis-always .area { fill-opacity: calc(var(--op) * 0.4); stroke-opacity: 0.8; }
    .vis-markers .area { stroke-opacity: 0.6; stroke-dasharray: 4 3; }
    .area.active, .area:focus-visible { fill-opacity: var(--op); stroke-opacity: 1; stroke-dasharray: none; }
    .marker { position: absolute; transform: translate(-50%, -100%); display: flex; flex-direction: column; align-items: center; line-height: 1.2;
      background: none; border: 0; padding: 0; cursor: pointer; color: var(--mk); }
    .marker ion-icon { width: var(--size); height: var(--size); filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5)); transition: transform 0.15s ease; }
    .marker.active ion-icon, .marker:focus-visible ion-icon { transform: scale(1.25); }
    .marker .label { margin-top: 2px; padding: 1px 6px; border-radius: 4px; font-size: 0.8rem; background: rgb(255 255 255 / 0.85); color: #000; white-space: nowrap; }
    .vis-hover .marker:not(.active) { opacity: 0.55; }
    .panel { flex: 1; min-width: 0; line-height: 1.4; }
    .panel img { width: 100%; height: auto; border-radius: 4px; }
    .hint { color: var(--ion-color-medium); padding: 16px 0; }
    .caption { white-space: pre-line; margin: 8px 0 0; }
    table { width: 100%; border-collapse: collapse; font-size: 0.95rem; }
    th, td { text-align: start; padding: 6px 8px; border-bottom: 1px solid var(--ion-color-light-shade); }
    th { font-weight: 600; }
    td.number, th.number { text-align: end; }
    tbody tr { cursor: pointer; }
    tbody tr.active { background: color-mix(in srgb, var(--hl) 18%, transparent); }
    tbody tr:focus-visible { outline: 2px solid var(--hl); outline-offset: -2px; }
    .back { margin: 0 0 8px; }
    @media (width < 768px) { .advanced { display: none; } }
  `],
  template: `
  @if (section(); as section) {
    <ion-card>
      <okr-optional-card-header [intro]="section.intro" [introPosition]="section.introPosition" [title]="section.title" [subTitle]="section.subTitle" />
      <ion-card-content>
        @let c = config();
        <div class="wrap" [class.below]="layout() === 'below'" [style.--hl]="highlight()" [style.--op]="c.highlightOpacity" [style.--mk]="markerColor()">
          @if (!replaced()) {
            <div [class]="'map vis-' + c.areaVisibility" [style.width]="mapWidth()">
              @if (imageUrl()) { <img okrImg [src]="imageUrl()" [alt]="c.image.altText || section.title" (load)="onLoad($event)" /> }
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="group" [attr.aria-label]="store.i18n.imagemap_areas_label()">
                @for (area of shapes(); track area.id) {
                  @switch (area.shape) {
                    @case ('rect') {
                      <rect class="area" [class.active]="active() === area.id" [attr.x]="area.coords[0]" [attr.y]="area.coords[1]" [attr.width]="area.coords[2]" [attr.height]="area.coords[3]"
                        tabindex="0" [attr.role]="roleOf(area)" [attr.aria-label]="area.label" (mouseenter)="active.set(area.id)" (mouseleave)="leave(area)"
                        (focus)="active.set(area.id)" (blur)="leave(area)" (click)="activate(area)" (keydown.enter)="activate(area)"><title>{{ area.label }}</title></rect>
                    }
                    @case ('circle') {
                      <ellipse class="area" [class.active]="active() === area.id" [attr.cx]="area.coords[0]" [attr.cy]="area.coords[1]" [attr.rx]="area.coords[2]" [attr.ry]="area.coords[2] * aspect()"
                        tabindex="0" [attr.role]="roleOf(area)" [attr.aria-label]="area.label" (mouseenter)="active.set(area.id)" (mouseleave)="leave(area)"
                        (focus)="active.set(area.id)" (blur)="leave(area)" (click)="activate(area)" (keydown.enter)="activate(area)"><title>{{ area.label }}</title></ellipse>
                    }
                    @case ('polygon') {
                      <polygon class="area" [class.active]="active() === area.id" [attr.points]="points(area)"
                        tabindex="0" [attr.role]="roleOf(area)" [attr.aria-label]="area.label" (mouseenter)="active.set(area.id)" (mouseleave)="leave(area)"
                        (focus)="active.set(area.id)" (blur)="leave(area)" (click)="activate(area)" (keydown.enter)="activate(area)"><title>{{ area.label }}</title></polygon>
                    }
                  }
                }
              </svg>
              @for (area of markers(); track area.id) {
                <button type="button" class="marker" [class.active]="active() === area.id" [style.left.%]="area.coords[0]" [style.top.%]="area.coords[1]" [style.--size.px]="markerPx()"
                  [attr.aria-label]="area.label" [title]="area.label" (mouseenter)="active.set(area.id)" (mouseleave)="leave(area)"
                  (focus)="active.set(area.id)" (blur)="leave(area)" (click)="activate(area)">
                  <ion-icon src="{{ (area.icon || c.markerIcon) | svgIcon }}" aria-hidden="true" />
                  @if (c.showLabels) { <span class="label">{{ area.label }}</span> }
                </button>
              }
            </div>
          }
          @if (c.panel !== 'none' && (layout() !== 'replace' || replaced())) {
            <div class="panel" aria-live="polite">
              @if (replaced()) {
                <ion-button class="back" fill="clear" size="small" (click)="selected.set(undefined)">
                  <ion-icon slot="start" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />{{ store.i18n.imagemap_back() }}
                </ion-button>
              }
              @switch (c.panel) {
                @case ('table') {
                  <table>
                    <thead><tr>
                      @for (col of c.columns; track col.key) { <th [class.number]="col.type === 'number'" [class.advanced]="col.advanced">{{ col.label }}</th> }
                    </tr></thead>
                    <tbody>
                      @for (area of c.areas; track area.id) {
                        <tr [class.active]="active() === area.id" tabindex="0" (mouseenter)="active.set(area.id)" (mouseleave)="leave(area)"
                          (focus)="active.set(area.id)" (click)="rowClick(area)" (keydown.enter)="rowClick(area)">
                          @for (col of c.columns; track col.key) {
                            <td [class.number]="col.type === 'number'" [class.advanced]="col.advanced">
                              @switch (col.type) {
                                @case ('link') { @if (area.values[col.key]) { <a [href]="area.values[col.key]" target="_blank" rel="noopener noreferrer" (click)="$event.stopPropagation()">{{ col.label }}</a> } }
                                @case ('download') { @if (area.values[col.key]) { <a [href]="fileUrl(area.values[col.key])" target="_blank" rel="noopener noreferrer" (click)="$event.stopPropagation()">{{ store.i18n.imagemap_download() }}</a> } }
                                @default { {{ cell(area, col) }} }
                              }
                            </td>
                          }
                        </tr>
                      }
                    </tbody>
                  </table>
                }
                @default {
                  @if (shownArea(); as area) {
                    @if (area.image?.url) { <img okrImg [src]="url(area.image?.url)" [alt]="area.image?.altText || area.label" /> }
                    @if (c.panel === 'detail') {
                      <h3>{{ area.label }}</h3>
                      @if (area.caption) { <p class="caption">{{ area.caption }}</p> }
                    }
                  } @else if (c.initial === 'image' && c.initialImage?.url) {
                    <img okrImg [src]="url(c.initialImage?.url)" [alt]="c.initialImage?.altText ?? ''" />
                  } @else {
                    <p class="hint">{{ c.hint || store.i18n.imagemap_hint_default() }}</p>
                  }
                }
              }
            </div>
          }
        </div>
      </ion-card-content>
    </ion-card>
  } @else {
    <okr-spinner />
  }
  `,
})
export class ImageMapSectionComponent {
  protected readonly store = inject(SectionStore);
  private readonly router = inject(Router);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  public section = input<ImageMapSection>();

  protected readonly config = computed(() => withImageMapDefaults(this.section()?.properties));
  protected readonly shapes = computed(() => this.config().areas.filter((a) => a.shape !== 'point'));
  protected readonly markers = computed(() => this.config().areas.filter((a) => a.shape === 'point'));
  protected readonly imageUrl = computed(() => this.url(this.config().image?.url));
  protected readonly highlight = computed(() => imageMapColorVar(this.config().highlightColor));
  protected readonly markerColor = computed(() => imageMapColorVar(this.config().markerColor));
  protected readonly markerPx = computed(() => imageMapMarkerPx(this.config().markerSize));

  /** the area under the pointer or focus */
  protected readonly active = signal<string | undefined>(undefined);
  /** the area clicked last: it stays in the panel when the pointer leaves */
  protected readonly selected = signal<string | undefined>(undefined);
  /** width / height of the image; a circle's radius is in percent of the width */
  protected readonly aspect = signal(1);

  private readonly narrow = signal(false);
  protected readonly layout = computed(() => effectiveLayout(this.config().panel, this.config().layout, this.narrow()));
  protected readonly mapWidth = computed(() =>
    this.config().panel !== 'none' && this.layout() === 'side' ? `${this.config().imageWidth}%` : '100%');
  /** layout 'replace': the panel stands in for the image once an area is selected */
  protected readonly replaced = computed(() => this.layout() === 'replace' && this.config().panel !== 'none' && !!this.selected());
  protected readonly shownArea = computed(() => {
    const id = this.active() ?? this.selected() ?? (this.config().initial === 'first' ? this.config().areas[0]?.id : undefined);
    return this.config().areas.find((a) => a.id === id);
  });

  constructor() {
    const query = globalThis.matchMedia?.(NARROW_QUERY);
    if (query) {
      this.narrow.set(query.matches);
      const listener = (e: MediaQueryListEvent) => this.narrow.set(e.matches);
      query.addEventListener('change', listener);
      inject(DestroyRef).onDestroy(() => query.removeEventListener('change', listener));
    }
  }

  protected onLoad(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (img.naturalWidth && img.naturalHeight) this.aspect.set(img.naturalWidth / img.naturalHeight);
  }

  protected points(area: ImageMapArea): string {
    return polygonPoints(area.coords);
  }

  protected roleOf(area: ImageMapArea): string {
    const t = area.action?.type;
    return t === ButtonAction.Navigate || t === ButtonAction.Browse || t === ButtonAction.Download ? 'link' : 'button';
  }

  protected leave(area: ImageMapArea): void {
    if (this.active() === area.id) this.active.set(undefined);
  }

  protected url(path: string | undefined): string {
    return path ? toAbsoluteImageUrl(getImgixUrl(path), this.imgixBaseUrl) : '';
  }

  protected fileUrl(path: string): string {
    return path.startsWith('http') ? path : `${this.imgixBaseUrl}/${path}`;
  }

  protected cell(area: ImageMapArea, column: ImageMapColumn): string {
    return column.key === 'label' ? area.label : (area.values?.[column.key] ?? '');
  }

  protected async rowClick(area: ImageMapArea): Promise<void> {
    if (this.config().rowClick === 'action') await this.activate(area);
    else this.selected.set(area.id);
  }

  /** A click on an area: select it for the panel, then run its action. */
  protected async activate(area: ImageMapArea): Promise<void> {
    this.selected.set(area.id);
    const url = area.action?.url?.trim() ?? '';
    switch (area.action?.type) {
      case ButtonAction.Navigate:
        if (url) await navigateByUrl(this.router, imageMapRoute(url, this.store.tenantId()));
        break;
      case ButtonAction.Browse:
        if (isImageMapBrowseUrl(url)) await Browser.open({ url }); // http(s) only, also for docs written outside the editor
        break;
      case ButtonAction.Download:
        if (url) await downloadToBrowser(this.toastController, this.fileUrl(url));
        break;
      case ButtonAction.Zoom: {
        const path = url || area.image?.url;
        if (path) await showZoomedImage(this.modalController, path, this.store.i18n.imagemap_zoomed(), IMAGE_STYLE_SHAPE, area.label, 'modal-fullscreen');
        break;
      }
      default:
        break;
    }
  }
}
