import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, ElementRef, inject, input, model, output, signal, untracked, viewChild } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonIcon, IonInput, IonItem, IonLabel, IonNote, IonRange, IonSegment, IonSegmentButton, IonSelect,
  IonSelectOption, IonTextarea, IonToggle,
} from '@ionic/angular';

import { ArticleHeaderEdit, historyKey, type ArticleHeaderChange } from '@okr/cms-article-feature';
import { ImagesConfiguration, SECTION_PANEL_FIELDS, SectionPanel } from '@okr/cms-section-ui';
import {
  ARTICLE_EDITOR_I18N_KEYS, circleFromDrag, clampPct, createHistory, IMAGEMAP_ACTIONS, IMAGEMAP_EDITOR_I18N_KEYS, imageMapActionNeedsUrl,
  imageMapAreaIndex, imageMapColorVar, imageMapMarkerPx, moveArea, newAreaId, nextAreaLabel, noAction, polygonPoints, record, rectFromDrag,
  redo, restErrors, SECTION_I18N_KEYS, SECTION_ICON_PICKER, undo, validateSection, withImageMapDefaults,
  type ArticlePreviewDevice, type EditorHistory, type ImageMapEditorI18n, type SectionErrors,
} from '@okr/cms-section-util';
import { ColorsIonic } from '@okr/shared-categories';
import { ENV } from '@okr/shared-config';
import { I18nService, TranslatePipe } from '@okr/shared-i18n';
import {
  ButtonAction, CategoryListModel, ImageConfig, ImageMapArea, ImageMapColumn, ImageMapConfig, ImageMapSection, ImageMapShape, IMAGEMAP_COLUMN_TYPES,
  IMAGEMAP_INITIALS, IMAGEMAP_LAYOUTS, IMAGEMAP_MARKER_SIZES, IMAGEMAP_PANELS, IMAGEMAP_VISIBILITIES, SectionModel, UserModel,
} from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ErrorNote, ImgDirective, EditorPanelWidth, PanelWidthToggle } from '@okr/shared-ui';
import { getImgixUrl, imageAudienceOf, toAbsoluteImageUrl } from '@okr/shared-util-core';

type Device = Exclude<ArticlePreviewDevice, 'auto'>;
type Tool = 'select' | ImageMapShape;
const DEVICES: readonly Device[] = ['mobile', 'tablet', 'desktop'];
const DEVICE_WIDTHS: Record<Device, string> = { mobile: '390px', tablet: '768px', desktop: '100%' };
const TOOLS: readonly Tool[] = ['select', 'point', 'rect', 'circle', 'polygon'];
const TOOL_ICONS: Record<Tool, string> = { select: 'hand-left', point: 'location', rect: 'square', circle: 'ellipse', polygon: 'shapes' };

/** an area being drawn: two corners (rect, circle) or the vertices so far (polygon) */
interface Draft { shape: ImageMapShape; coords: number[]; start?: { x: number; y: number } }
/** an area being dragged */
interface Drag { id: string; x: number; y: number; origin: ImageMapArea }

/**
 * The image map editor (spec 1.205 §6), a part editor: a toolbar (devices, tools, undo, redo, delete), the image with its areas,
 * and a panel. «Auswählen» selects and moves areas; «Punkt» sets a marker with a click; «Rechteck» and «Kreis» are drawn by dragging;
 * «Polygon» adds a vertex per click and closes on a double-click (Esc cancels). Arrow keys nudge the selected area by 0.5 %
 * (Shift: 2 %). The panel shows the selected area, else «Abschnitt» with image, reaction panel, markers and table columns.
 *
 * It edits `formData` of `SectionEditModal`, which saves (change confirmation) as for every other section. The undo history is its own.
 */
@Component({
  selector: 'okr-imagemap-editor',
  standalone: true,
  imports: [
    PanelWidthToggle, ArticleHeaderEdit, AsyncPipe, ErrorNote, ImagesConfiguration, ImgDirective, NgTemplateOutlet, SectionPanel, SvgIconPipe, TranslatePipe,
    IonButton, IonCard, IonCardContent, IonIcon, IonInput, IonItem, IonLabel, IonNote, IonRange, IonSegment, IonSegmentButton, IonSelect,
    IonSelectOption, IonTextarea, IonToggle,
  ],
  host: { '(document:keydown)': 'onKeydown($event)' },
  styles: [`
    :host { display: flex; flex-direction: column; height: 100%; }
    .bar { flex: none; display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 8px; border-bottom: 1px solid var(--ion-color-light-shade); }
    .bar ion-segment { flex: none; min-height: 36px; }
    .bar ion-segment.devices { width: 300px; }
    .bar ion-segment-button { min-height: 34px; min-width: 0; --padding-start: 6px; --padding-end: 6px; }
    .bar ion-button { flex: none; margin: 0; }
    .work { flex: 1; min-height: 0; display: flex; }
    .canvas { flex: 1; min-width: 0; overflow: auto; padding: 16px; background: var(--ion-color-light); }
    .page { margin: 0 auto; transition: max-width 0.2s ease; }
    .page ion-card { margin: 0; }
    .stage { position: relative; line-height: 0; user-select: none; touch-action: none; }
    .stage img { width: 100%; height: auto; pointer-events: none; }
    .stage svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .stage.drawing { cursor: crosshair; }
    .area { fill: var(--hl); fill-opacity: 0.25; stroke: var(--hl); stroke-width: 2; vector-effect: non-scaling-stroke; cursor: move; }
    .area.selected { fill-opacity: 0.5; stroke-width: 3; stroke: var(--ion-color-warning); }
    .area.invalid { stroke: var(--ion-color-danger); stroke-dasharray: 4 3; }
    .draft { fill: var(--ion-color-warning); fill-opacity: 0.2; stroke: var(--ion-color-warning); stroke-width: 2; stroke-dasharray: 4 3; vector-effect: non-scaling-stroke; pointer-events: none; }
    .vertex { fill: var(--ion-color-warning); pointer-events: none; }
    .marker { position: absolute; transform: translate(-50%, -100%); display: flex; flex-direction: column; align-items: center; line-height: 1.2;
      color: var(--mk); cursor: move; }
    .marker ion-icon { width: var(--size); height: var(--size); filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5)); }
    .marker.selected ion-icon { color: var(--ion-color-warning); transform: scale(1.25); }
    .marker.invalid ion-icon { color: var(--ion-color-danger); }
    .marker .label { margin-top: 2px; padding: 1px 6px; border-radius: 4px; font-size: 0.8rem; background: rgb(255 255 255 / 0.85); color: #000; white-space: nowrap; }
    .empty { display: flex; align-items: center; justify-content: center; min-height: 240px; line-height: 1.4; color: var(--ion-color-medium);
      border: 2px dashed var(--ion-color-medium); border-radius: 8px; padding: 16px; text-align: center; }
    .hint { display: block; margin: 12px 4px 0; font-size: 0.85rem; }

    .panel { flex: none; width: 360px; overflow: auto; overscroll-behavior: contain; padding-bottom: 24px; border-inline-start: 1px solid var(--ion-color-light-shade); background: var(--ion-background-color, #fff); }

    /* the settings panel at half the width (okr-panel-width-toggle), side by side only */

    @media (width >= 1024px) { .panel.wide { width: 50%; } }
    .panel-head { display: flex; align-items: center; gap: 4px; padding: 12px 16px 0; }
    .panel-head h2 { flex: 1; margin: 0; font-size: 1.1rem; font-weight: 600; }
    .card-title { display: block; margin: 0 0 4px; font-weight: 600; }
    .icon-row { display: flex; align-items: center; gap: 8px; }
    .icon-row ion-icon { width: 28px; height: 28px; }
    .column { border-top: 1px solid var(--ion-color-light-shade); padding-top: 8px; margin-top: 8px; }
    .rest { padding: 0 16px; }
    @media (width < 1024px) {
      .work { flex-direction: column; }
      .canvas { flex: 1 1 0; }
      .panel { flex: 0 1 auto; width: auto; max-height: 45%; border-inline-start: 0; border-top: 1px solid var(--ion-color-light-shade); }
      .bar ion-segment.devices { display: none; }
    }
  `],
  template: `
    @let t = i18n;
    @let c = config();
    <div class="bar">
      <ion-segment class="devices" [value]="device()" [attr.aria-label]="t.article_editor_device_label()" (ionChange)="chooseDevice($event.detail.value)">
        @for (name of devices; track name) { <ion-segment-button [value]="name"><ion-label>{{ deviceLabels()[name] }}</ion-label></ion-segment-button> }
      </ion-segment>
      <ion-segment [value]="tool()" [attr.aria-label]="t.imagemap_editor_tool_label()" (ionChange)="chooseTool($event.detail.value)">
        @for (name of tools; track name) {
          <ion-segment-button [value]="name" [title]="toolLabels()[name]" [attr.aria-label]="toolLabels()[name]">
            <ion-icon src="{{ toolIcons[name] | svgIcon }}" aria-hidden="true" />
          </ion-segment-button>
        }
      </ion-segment>
      <ion-button fill="clear" size="small" [disabled]="history().past.length === 0" [title]="t.article_editor_undo()" [attr.aria-label]="t.article_editor_undo()" (click)="step('undo')">
        <ion-icon slot="icon-only" src="{{ 'undo' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <ion-button fill="clear" size="small" [disabled]="history().future.length === 0" [title]="t.article_editor_redo()" [attr.aria-label]="t.article_editor_redo()" (click)="step('redo')">
        <ion-icon slot="icon-only" src="{{ 'redo' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <ion-button fill="clear" size="small" color="danger" [disabled]="!selectedArea()" [title]="t.imagemap_editor_delete()" [attr.aria-label]="t.imagemap_editor_delete()" (click)="removeArea()">
        <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" aria-hidden="true" />
      </ion-button>
      <okr-panel-width-toggle [widenLabel]="t.article_editor_panel_widen()" [narrowLabel]="t.article_editor_panel_narrow()" />
    </div>
    <div class="work">
      <div class="canvas">
        <div class="page" [style.max-width]="deviceWidth()">
          <ion-card>
            <okr-article-header-edit [title]="section().title ?? ''" [subTitle]="section().subTitle ?? ''" [intro]="section().intro ?? ''" [introPosition]="section().introPosition ?? 'below'"
              [titlePlaceholder]="t.article_editor_canvas_titlePlaceholder()" [subTitlePlaceholder]="t.article_editor_canvas_subTitlePlaceholder()"
              [introPlaceholder]="t.article_editor_canvas_introPlaceholder()" (headerChange)="onHeaderChange($event)" />
            <ion-card-content>
              @if (imageUrl()) {
                <div #stage class="stage" [class.drawing]="tool() !== 'select'" [style.--hl]="highlight()" [style.--mk]="markerColor()"
                  (pointerdown)="onPointerDown($event)" (pointermove)="onPointerMove($event)" (pointerup)="onPointerUp($event)" (dblclick)="closePolygon()">
                  <img okrImg eager [src]="imageUrl()" [alt]="c.image.altText" (load)="onLoad($event)" />
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                    @for (area of c.areas; track area.id; let i = $index) {
                      @switch (area.shape) {
                        @case ('rect') {
                          <rect class="area" [class.selected]="selectedId() === area.id" [class.invalid]="invalid().has(i)" [attr.data-id]="area.id"
                            [attr.x]="area.coords[0]" [attr.y]="area.coords[1]" [attr.width]="area.coords[2]" [attr.height]="area.coords[3]"><title>{{ area.label }}</title></rect>
                        }
                        @case ('circle') {
                          <ellipse class="area" [class.selected]="selectedId() === area.id" [class.invalid]="invalid().has(i)" [attr.data-id]="area.id"
                            [attr.cx]="area.coords[0]" [attr.cy]="area.coords[1]" [attr.rx]="area.coords[2]" [attr.ry]="area.coords[2] * aspect()"><title>{{ area.label }}</title></ellipse>
                        }
                        @case ('polygon') {
                          <polygon class="area" [class.selected]="selectedId() === area.id" [class.invalid]="invalid().has(i)" [attr.data-id]="area.id"
                            [attr.points]="points(area.coords)"><title>{{ area.label }}</title></polygon>
                        }
                      }
                    }
                    @if (draft(); as d) {
                      @switch (d.shape) {
                        @case ('rect') { <rect class="draft" [attr.x]="d.coords[0]" [attr.y]="d.coords[1]" [attr.width]="d.coords[2]" [attr.height]="d.coords[3]" /> }
                        @case ('circle') { <ellipse class="draft" [attr.cx]="d.coords[0]" [attr.cy]="d.coords[1]" [attr.rx]="d.coords[2]" [attr.ry]="d.coords[2] * aspect()" /> }
                        @case ('polygon') {
                          <polyline class="draft" [attr.points]="points(d.coords)" />
                          @for (v of vertices(d.coords); track $index) { <ellipse class="vertex" [attr.cx]="v.x" [attr.cy]="v.y" rx="0.6" [attr.ry]="0.6 * aspect()" /> }
                        }
                      }
                    }
                  </svg>
                  @for (area of c.areas; track area.id; let i = $index) {
                    @if (area.shape === 'point') {
                      <div class="marker" [class.selected]="selectedId() === area.id" [class.invalid]="invalid().has(i)" [attr.data-id]="area.id"
                        [style.left.%]="area.coords[0]" [style.top.%]="area.coords[1]" [style.--size.px]="markerPx()" [title]="area.label">
                        <ion-icon src="{{ (area.icon || c.markerIcon) | svgIcon }}" aria-hidden="true" [attr.data-id]="area.id" />
                        @if (c.showLabels) { <span class="label" [attr.data-id]="area.id">{{ area.label }}</span> }
                      </div>
                    }
                  }
                </div>
              } @else {
                <div class="empty">{{ t.imagemap_editor_canvas_empty() }}</div>
              }
            </ion-card-content>
          </ion-card>
          <ion-note class="hint">{{ tool() === 'polygon' ? t.imagemap_editor_canvas_polygon() : t.imagemap_editor_canvas_hint() }}</ion-note>
        </div>
      </div>

      <div class="panel" [class.wide]="panelWidth.wide()" role="region" [attr.aria-label]="t.imagemap_editor_panel_label()">
        @if (selectedArea(); as area) {
          <div class="panel-head">
            <ion-button fill="clear" size="small" [title]="t.imagemap_editor_panel_back()" [attr.aria-label]="t.imagemap_editor_panel_back()" (click)="select(undefined)">
              <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" aria-hidden="true" />
            </ion-button>
            <h2>{{ t.imagemap_editor_panel_area() }}</h2>
          </div>
          <ng-container [ngTemplateOutlet]="restErrors" />
          <ion-card>
            <ion-card-content>
              <ion-item lines="none">
                <ion-input [label]="t.imagemap_editor_label_label()" labelPlacement="stacked" [value]="area.label" [maxlength]="100"
                  (ionInput)="setArea({ label: $any($event.detail.value) ?? '' }, 'label')" />
              </ion-item>
              <ion-note>{{ t.imagemap_editor_label_helper() }}</ion-note>
              <okr-error-note [errors]="areaErrors('label')" />
              <okr-error-note [errors]="areaErrors('coords')" />
              @if (area.shape === 'point') {
                <div class="icon-row">
                  <ion-icon src="{{ (area.icon || c.markerIcon) | svgIcon }}" aria-hidden="true" />
                  <ion-button fill="outline" size="small" (click)="pickIcon(area.icon)">{{ t.imagemap_editor_icon_choose() }}</ion-button>
                  @if (area.icon) { <ion-button fill="clear" size="small" (click)="setArea({ icon: '' })">{{ t.imagemap_editor_icon_default() }}</ion-button> }
                </div>
              }
              <ion-item lines="none">
                <ion-select [label]="t.imagemap_editor_action_label()" labelPlacement="stacked" interface="popover" [value]="area.action.type"
                  (ionChange)="setAction({ type: $event.detail.value })">
                  @for (a of actions; track a) { <ion-select-option [value]="a">{{ actionLabels()[a] }}</ion-select-option> }
                </ion-select>
              </ion-item>
              @if (needsUrl(area.action.type) || area.action.type === zoomAction) {
                <ion-item lines="none">
                  <ion-input [label]="t.imagemap_editor_url_label()" labelPlacement="stacked" [value]="area.action.url"
                    (ionInput)="setAction({ url: $any($event.detail.value) ?? '' }, 'url')" />
                </ion-item>
                <ion-note>{{ urlHelpers()[area.action.type] }}</ion-note>
                <okr-error-note [errors]="areaErrors('url')" />
              }
            </ion-card-content>
          </ion-card>
          @if (c.panel === 'image' || c.panel === 'detail' || area.action.type === zoomAction) {
            <ion-card>
              <ion-card-content>
                <span class="card-title">{{ t.imagemap_editor_areaImage_label() }}</span>
                <okr-images-config [audience]="audience()" [images]="area.image?.url ? [area.image!] : []" (imagesChange)="setAreaImage($event)" [multiple]="false" [embedded]="true"
                  [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="false" [i18n]="t" />
                <okr-error-note [errors]="areaErrors('image')" />
                @if (c.panel === 'detail') {
                  <ion-item lines="none">
                    <ion-textarea [label]="t.imagemap_editor_caption_label()" labelPlacement="stacked" [autoGrow]="true" [value]="area.caption"
                      (ionInput)="setArea({ caption: $any($event.detail.value) ?? '' }, 'caption')" />
                  </ion-item>
                  <okr-error-note [errors]="areaErrors('caption')" />
                }
              </ion-card-content>
            </ion-card>
          }
          @if (c.panel === 'table' && c.columns.length > 0) {
            <ion-card>
              <ion-card-content>
                <span class="card-title">{{ t.imagemap_editor_values_label() }}</span>
                @for (col of c.columns; track col.key) {
                  @if (col.key !== 'label') {
                    <ion-item lines="none">
                      <ion-input [label]="col.label" labelPlacement="stacked" [value]="area.values[col.key] ?? ''"
                        (ionInput)="setValue(col.key, $any($event.detail.value) ?? '')" />
                    </ion-item>
                  }
                }
              </ion-card-content>
            </ion-card>
          }
        } @else {
          <okr-section-panel [section]="section()" (sectionChange)="setSection($event)" [(showDetails)]="advanced"
            [currentUser]="currentUser()" [roles]="roles()" [states]="states()" [allTags]="allTags()" [i18n]="t" [errors]="errors()">
            <ng-container ngProjectAs="[okrPanelErrors]"><ng-container [ngTemplateOutlet]="restErrors" /></ng-container>
            <ion-card>
              <ion-card-content>
                <span class="card-title">{{ t.imagemap_editor_panel_image() }}</span>
                <okr-images-config [audience]="audience()" [images]="c.image.url ? [c.image] : []" (imagesChange)="setBaseImage($event)" [multiple]="false" [embedded]="true"
                  [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="false" [i18n]="t" />
                <okr-error-note [errors]="errorsFor('imagemap.image')" />
              </ion-card-content>
            </ion-card>
            <ion-card>
              <ion-card-content>
                <span class="card-title">{{ t.imagemap_editor_panel_reaction() }}</span>
                <ion-item lines="none">
                  <ion-select [label]="t.imagemap_editor_panelType_label()" labelPlacement="stacked" interface="popover" [value]="c.panel" (ionChange)="setConfig({ panel: $event.detail.value }, 'panel')">
                    @for (p of panels; track p) { <ion-select-option [value]="p">{{ label('panelType', p) }}</ion-select-option> }
                  </ion-select>
                </ion-item>
                @if (c.panel !== 'none') {
                  <ion-item lines="none">
                    <ion-select [label]="t.imagemap_editor_layout_label()" labelPlacement="stacked" interface="popover" [value]="c.layout" (ionChange)="setConfig({ layout: $event.detail.value }, 'layout')">
                      @for (l of layouts; track l) { <ion-select-option [value]="l">{{ label('layout', l) }}</ion-select-option> }
                    </ion-select>
                  </ion-item>
                  @if (c.layout === 'side' && advanced()) {
                    <ion-item lines="none">
                      <ion-range [label]="t.imagemap_editor_imageWidth_label()" labelPlacement="stacked" [min]="20" [max]="80" [step]="5" [pin]="true" [value]="c.imageWidth"
                        (ionChange)="setConfig({ imageWidth: $any($event.detail.value) }, 'imageWidth')" />
                    </ion-item>
                    <okr-error-note [errors]="errorsFor('imagemap.imageWidth')" />
                  }
                  @if (c.panel === 'table') {
                    <ion-item lines="none">
                      <ion-select [label]="t.imagemap_editor_rowClick_label()" labelPlacement="stacked" interface="popover" [value]="c.rowClick" (ionChange)="setConfig({ rowClick: $event.detail.value }, 'rowClick')">
                        <ion-select-option value="select">{{ t.imagemap_editor_rowClick_select() }}</ion-select-option>
                        <ion-select-option value="action">{{ t.imagemap_editor_rowClick_action() }}</ion-select-option>
                      </ion-select>
                    </ion-item>
                  } @else {
                    <ion-item lines="none">
                      <ion-select [label]="t.imagemap_editor_initial_label()" labelPlacement="stacked" interface="popover" [value]="c.initial" (ionChange)="setConfig({ initial: $event.detail.value }, 'initial')">
                        @for (i of initials; track i) { <ion-select-option [value]="i">{{ label('initial', i) }}</ion-select-option> }
                      </ion-select>
                    </ion-item>
                    @if (c.initial === 'hint') {
                      <ion-item lines="none">
                        <ion-input [label]="t.imagemap_editor_hint_label()" labelPlacement="stacked" [value]="c.hint" [maxlength]="300"
                          (ionInput)="setConfig({ hint: $any($event.detail.value) ?? '' }, 'hint')" />
                      </ion-item>
                      <okr-error-note [errors]="errorsFor('imagemap.hint')" />
                    }
                    @if (c.initial === 'image') {
                      <okr-images-config [audience]="audience()" [images]="c.initialImage?.url ? [c.initialImage!] : []" (imagesChange)="setInitialImage($event)" [multiple]="false" [embedded]="true"
                        [storagePath]="storagePath()" [currentUser]="currentUser()" [readOnly]="false" [i18n]="t" />
                    }
                  }
                }
              </ion-card-content>
            </ion-card>
            <ion-card>
              <ion-card-content>
                <span class="card-title">{{ t.imagemap_editor_panel_markers() }}</span>
                <ion-item lines="none">
                  <ion-select [label]="t.imagemap_editor_visibility_label()" labelPlacement="stacked" interface="popover" [value]="c.areaVisibility" (ionChange)="setConfig({ areaVisibility: $event.detail.value }, 'areaVisibility')">
                    @for (v of visibilities; track v) { <ion-select-option [value]="v">{{ label('visibility', v) }}</ion-select-option> }
                  </ion-select>
                </ion-item>
                <div class="icon-row">
                  <ion-icon src="{{ c.markerIcon | svgIcon }}" aria-hidden="true" />
                  <ion-button fill="outline" size="small" (click)="pickIcon(c.markerIcon, true)">{{ t.imagemap_editor_icon_choose() }}</ion-button>
                </div>
                <ion-item lines="none">
                  <ion-select [label]="t.imagemap_editor_markerSize_label()" labelPlacement="stacked" interface="popover" [value]="c.markerSize" (ionChange)="setConfig({ markerSize: $event.detail.value }, 'markerSize')">
                    @for (s of sizes; track s) { <ion-select-option [value]="s">{{ s }}</ion-select-option> }
                  </ion-select>
                </ion-item>
                <ion-item lines="none">
                  <ion-toggle [checked]="c.showLabels" (ionChange)="setConfig({ showLabels: $event.detail.checked }, 'showLabels')">{{ t.imagemap_editor_showLabels_label() }}</ion-toggle>
                </ion-item>
                @if (advanced()) {
                  <ion-item lines="none">
                    <ion-select [label]="t.imagemap_editor_markerColor_label()" labelPlacement="stacked" interface="popover" [value]="c.markerColor" (ionChange)="setConfig({ markerColor: $event.detail.value }, 'markerColor')">
                      @for (col of colors; track col.id) { <ion-select-option [value]="col.id">{{ (col.i18nBase + '.label') | translate | async }}</ion-select-option> }
                    </ion-select>
                  </ion-item>
                  <ion-item lines="none">
                    <ion-select [label]="t.imagemap_editor_highlightColor_label()" labelPlacement="stacked" interface="popover" [value]="c.highlightColor" (ionChange)="setConfig({ highlightColor: $event.detail.value }, 'highlightColor')">
                      @for (col of colors; track col.id) { <ion-select-option [value]="col.id">{{ (col.i18nBase + '.label') | translate | async }}</ion-select-option> }
                    </ion-select>
                  </ion-item>
                  <ion-item lines="none">
                    <ion-range [label]="t.imagemap_editor_highlightOpacity_label()" labelPlacement="stacked" [min]="0.1" [max]="1" [step]="0.1" [pin]="true" [value]="c.highlightOpacity"
                      (ionChange)="setConfig({ highlightOpacity: $any($event.detail.value) }, 'highlightOpacity')" />
                  </ion-item>
                  <okr-error-note [errors]="errorsFor('imagemap.highlightOpacity')" />
                }
              </ion-card-content>
            </ion-card>
            @if (c.panel === 'table') {
              <ion-card>
                <ion-card-content>
                  <span class="card-title">{{ t.imagemap_editor_panel_columns() }}</span>
                  @for (col of c.columns; track $index; let i = $index) {
                    <div class="column">
                      <ion-item lines="none">
                        <ion-input [label]="t.imagemap_editor_column_label()" labelPlacement="stacked" [value]="col.label" (ionInput)="setColumn(i, { label: $any($event.detail.value) ?? '' })" />
                      </ion-item>
                      <okr-error-note [errors]="errorsFor('imagemap.c' + i + '.label')" />
                      @if (advanced()) {
                        <ion-item lines="none">
                          <ion-input [label]="t.imagemap_editor_column_key()" labelPlacement="stacked" [value]="col.key" (ionInput)="setColumn(i, { key: $any($event.detail.value) ?? '' })" />
                        </ion-item>
                      }
                      <okr-error-note [errors]="errorsFor('imagemap.c' + i + '.key')" />
                      <ion-item lines="none">
                        <ion-select [label]="t.imagemap_editor_column_type()" labelPlacement="stacked" interface="popover" [value]="col.type" (ionChange)="setColumn(i, { type: $event.detail.value })">
                          @for (ct of columnTypes; track ct) { <ion-select-option [value]="ct">{{ label('columnType', ct) }}</ion-select-option> }
                        </ion-select>
                      </ion-item>
                      <ion-item lines="none">
                        <ion-toggle [checked]="col.advanced" (ionChange)="setColumn(i, { advanced: $event.detail.checked })">{{ t.imagemap_editor_column_advanced() }}</ion-toggle>
                      </ion-item>
                      <ion-button fill="clear" size="small" color="danger" (click)="removeColumn(i)">{{ t.imagemap_editor_column_remove() }}</ion-button>
                    </div>
                  }
                  <ion-button fill="outline" size="small" (click)="addColumn()">
                    <ion-icon slot="start" src="{{ 'add' | svgIcon }}" aria-hidden="true" />{{ t.imagemap_editor_column_add() }}
                  </ion-button>
                </ion-card-content>
              </ion-card>
            }
          </okr-section-panel>
        }
      </div>
      <ng-template #restErrors>
        @if (rest().length > 0) {
          <div class="rest">
            <ion-note>{{ t.imagemap_editor_panel_errors() }}</ion-note>
            @for (error of rest(); track error.field) { <okr-error-note [errors]="error.messages" /> }
          </div>
        }
      </ng-template>
    </div>
  `,
})
export class ImageMapEditor {
  protected readonly panelWidth = inject(EditorPanelWidth);
  private readonly i18nService = inject(I18nService);
  private readonly iconPicker = inject(SECTION_ICON_PICKER, { optional: true });
  private readonly imgixBaseUrl = inject(ENV).services.imgixBaseUrl;

  // inputs
  public readonly formData = model.required<ImageMapSection>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly roles = input.required<CategoryListModel>();
  public readonly states = input.required<CategoryListModel>();
  public readonly allTags = input('');
  public readonly tenantId = input.required<string>();

  // outputs
  public readonly valid = output<boolean>();

  private readonly stage = viewChild<ElementRef<HTMLElement>>('stage');

  protected readonly i18n = this.i18nService.translateAll({ ...SECTION_I18N_KEYS, ...ARTICLE_EDITOR_I18N_KEYS, ...IMAGEMAP_EDITOR_I18N_KEYS }) as ImageMapEditorI18n;
  protected readonly devices = DEVICES;
  protected readonly tools = TOOLS;
  protected readonly toolIcons = TOOL_ICONS;
  protected readonly actions = IMAGEMAP_ACTIONS;
  protected readonly zoomAction = ButtonAction.Zoom;
  protected readonly panels = IMAGEMAP_PANELS;
  protected readonly layouts = IMAGEMAP_LAYOUTS;
  protected readonly initials = IMAGEMAP_INITIALS;
  protected readonly visibilities = IMAGEMAP_VISIBILITIES;
  protected readonly sizes = IMAGEMAP_MARKER_SIZES;
  protected readonly columnTypes = IMAGEMAP_COLUMN_TYPES;
  protected readonly colors = ColorsIonic.filter((c) => c.id !== 9); // no white on a light image

  // the section
  protected readonly section = computed(() => this.formData());
  protected readonly config = computed(() => withImageMapDefaults(this.section().properties));
  protected readonly imageUrl = computed(() => {
    const path = this.config().image?.url;
    return path ? toAbsoluteImageUrl(getImgixUrl(path), this.imgixBaseUrl) : '';
  });
  protected readonly highlight = computed(() => imageMapColorVar(this.config().highlightColor));
  protected readonly markerColor = computed(() => imageMapColorVar(this.config().markerColor));
  protected readonly markerPx = computed(() => imageMapMarkerPx(this.config().markerSize));
  protected readonly audience = computed(() => imageAudienceOf(this.section().roleNeeded));
  protected readonly storagePath = computed(() => `tenant/${this.tenantId()}/section/${this.section().okey}`);
  protected readonly aspect = signal(1);

  // selection and tools
  protected readonly selectedId = signal<string | undefined>(undefined);
  protected readonly selectedArea = computed(() => this.config().areas.find((a) => a.id === this.selectedId()));
  private readonly selectedIndex = computed(() => this.config().areas.findIndex((a) => a.id === this.selectedId()));
  protected readonly tool = signal<Tool>('select');
  protected readonly draft = signal<Draft | undefined>(undefined);
  private drag: Drag | undefined;

  // labels
  protected readonly device = signal<Device>('desktop');
  protected readonly deviceWidth = computed(() => DEVICE_WIDTHS[this.device()]);
  protected readonly deviceLabels = computed<Record<Device, string>>(() => ({
    mobile: this.i18n.article_editor_device_mobile(), tablet: this.i18n.article_editor_device_tablet(), desktop: this.i18n.article_editor_device_desktop(),
  }));
  protected readonly toolLabels = computed<Record<Tool, string>>(() => ({
    select: this.i18n.imagemap_editor_tool_select(), point: this.i18n.imagemap_editor_tool_point(), rect: this.i18n.imagemap_editor_tool_rect(),
    circle: this.i18n.imagemap_editor_tool_circle(), polygon: this.i18n.imagemap_editor_tool_polygon(),
  }));
  protected readonly actionLabels = computed<Partial<Record<ButtonAction, string>>>(() => ({
    [ButtonAction.None]: this.i18n.imagemap_editor_action_none(), [ButtonAction.Navigate]: this.i18n.imagemap_editor_action_navigate(),
    [ButtonAction.Browse]: this.i18n.imagemap_editor_action_browse(), [ButtonAction.Download]: this.i18n.imagemap_editor_action_download(),
    [ButtonAction.Zoom]: this.i18n.imagemap_editor_action_zoom(),
  }));
  protected readonly urlHelpers = computed<Partial<Record<ButtonAction, string>>>(() => ({
    [ButtonAction.Navigate]: this.i18n.imagemap_editor_url_navigate(), [ButtonAction.Browse]: this.i18n.imagemap_editor_url_browse(),
    [ButtonAction.Download]: this.i18n.imagemap_editor_url_download(), [ButtonAction.Zoom]: this.i18n.imagemap_editor_url_zoom(),
  }));

  /** «Erweitert», the toggle in the head of the section panel */
  protected readonly advanced = signal(false);

  // errors
  private readonly result = computed(() => validateSection(this.section()));
  protected readonly errors = computed(() => this.result().getErrors() as SectionErrors);
  protected readonly invalid = computed(() => new Set(Object.keys(this.errors()).map(imageMapAreaIndex).filter((i): i is number => i !== undefined)));
  protected readonly rest = computed(() => {
    const index = this.selectedIndex();
    const shown = index < 0
      ? [...SECTION_PANEL_FIELDS, 'imagemap.image', 'imagemap.imageWidth', 'imagemap.hint', 'imagemap.highlightOpacity', 'imagemap.c']
      : [`imagemap.a${index}.`];
    return restErrors(this.errors(), shown);
  });

  // undo history
  protected readonly history = signal<EditorHistory<ImageMapSection | undefined>>(createHistory<ImageMapSection | undefined>(undefined));

  constructor() {
    effect(() => this.valid.emit(this.result().isValid()));
    effect(() => {
      const current = this.formData();
      untracked(() => {
        const history = this.history();
        if (history.present === undefined) this.history.set(createHistory<ImageMapSection | undefined>(current));
        else if (current !== history.present) this.history.set(record(history, current));
      });
    });
    // an area that is gone (undo, «Abbrechen») is no longer selected
    effect(() => {
      const ids = this.config().areas.map((a) => a.id);
      untracked(() => {
        const id = this.selectedId();
        if (id && !ids.includes(id)) this.selectedId.set(undefined);
      });
    });
  }

  /************************************** changes *********************************************** */
  private change(next: ImageMapSection, tag?: string): void {
    this.history.update((h) => record(h, next, { tag }));
    this.formData.set(next);
  }

  protected setConfig(patch: Partial<ImageMapConfig>, tag?: string): void {
    this.change({ ...this.section(), properties: { ...this.config(), ...patch } }, tag);
  }

  private setAreas(areas: ImageMapArea[], tag?: string): void {
    this.setConfig({ areas }, tag);
  }

  protected setSection(section: SectionModel): void {
    if (section !== this.section()) this.change(section as ImageMapSection, 'section');
  }

  protected onHeaderChange({ field, value }: ArticleHeaderChange): void {
    this.change({ ...this.section(), [field]: value }, field);
  }

  protected setArea(patch: Partial<ImageMapArea>, tag?: string): void {
    const id = this.selectedId();
    if (!id) return;
    this.setAreas(this.config().areas.map((a) => (a.id === id ? { ...a, ...patch } : a)), tag ? `${tag}${id}` : undefined);
  }

  protected setAction(patch: Partial<ImageMapArea['action']>, tag?: string): void {
    const area = this.selectedArea();
    if (!area) return;
    this.setArea({ action: { ...area.action, ...patch, type: Number(patch.type ?? area.action.type) as ButtonAction } }, tag);
  }

  protected setValue(key: string, value: string): void {
    const area = this.selectedArea();
    if (area) this.setArea({ values: { ...area.values, [key]: value } }, `value-${key}`);
  }

  protected setAreaImage(images: ImageConfig[]): void {
    const area = this.selectedArea();
    if (!area) return;
    const { image: _old, ...rest } = area;
    this.setAreas(this.config().areas.map((a) => (a.id === area.id ? (images[0] ? { ...rest, image: images[0] } : rest) : a)));
  }

  protected setBaseImage(images: ImageConfig[]): void {
    if (images[0]) this.setConfig({ image: images[0] });
  }

  protected setInitialImage(images: ImageConfig[]): void {
    const { initialImage: _old, ...rest } = this.config();
    this.change({ ...this.section(), properties: images[0] ? { ...rest, initialImage: images[0] } : rest });
  }

  protected setColumn(index: number, patch: Partial<ImageMapColumn>): void {
    this.setConfig({ columns: this.config().columns.map((c, i) => (i === index ? { ...c, ...patch } : c)) }, `column${index}`);
  }

  protected addColumn(): void {
    const n = this.config().columns.length + 1;
    this.setConfig({ columns: [...this.config().columns, { key: `col${n}`, label: '', type: 'text', advanced: false }] });
  }

  protected removeColumn(index: number): void {
    this.setConfig({ columns: this.config().columns.filter((_, i) => i !== index) });
  }

  protected removeArea(): void {
    const id = this.selectedId();
    if (!id) return;
    this.selectedId.set(undefined);
    this.setAreas(this.config().areas.filter((a) => a.id !== id));
  }

  protected select(id: string | undefined): void {
    this.selectedId.set(id);
  }

  protected async pickIcon(current: string, forSection = false): Promise<void> {
    const name = await this.iconPicker?.pick(current || this.config().markerIcon);
    if (!name) return;
    if (forSection) this.setConfig({ markerIcon: name });
    else this.setArea({ icon: name });
  }

  /************************************** drawing *********************************************** */
  private pct(event: PointerEvent | MouseEvent): { x: number; y: number } | undefined {
    const el = this.stage()?.nativeElement;
    if (!el) return undefined;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return undefined;
    return { x: clampPct(((event.clientX - r.left) / r.width) * 100), y: clampPct(((event.clientY - r.top) / r.height) * 100) };
  }

  private addArea(shape: ImageMapShape, coords: number[]): void {
    const areas = this.config().areas;
    const area: ImageMapArea = {
      id: newAreaId(), label: nextAreaLabel(areas, this.i18n.imagemap_editor_area_default()), shape, coords, icon: '', action: noAction(), caption: '', values: {},
    };
    this.setAreas([...areas, area]);
    this.selectedId.set(area.id);
    this.tool.set('select');
  }

  protected onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return;
    const p = this.pct(event);
    if (!p) return;
    const tool = this.tool();
    if (tool === 'select') {
      const id = (event.target as Element | null)?.closest?.('[data-id]')?.getAttribute('data-id') ?? undefined;
      this.selectedId.set(id);
      const area = this.config().areas.find((a) => a.id === id);
      if (area) {
        this.drag = { id: area.id, x: p.x, y: p.y, origin: area };
        (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
      }
      return;
    }
    if (tool === 'point') { this.addArea('point', [p.x, p.y]); return; }
    if (tool === 'polygon') {
      const d = this.draft();
      this.draft.set({ shape: 'polygon', coords: [...(d?.shape === 'polygon' ? d.coords : []), p.x, p.y] });
      return;
    }
    this.draft.set({ shape: tool, coords: tool === 'rect' ? [p.x, p.y, 0, 0] : [p.x, p.y, 0], start: p });
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  protected onPointerMove(event: PointerEvent): void {
    const p = this.pct(event);
    if (!p) return;
    if (this.drag) {
      const moved = moveArea(this.drag.origin, p.x - this.drag.x, p.y - this.drag.y);
      const id = this.drag.id;
      this.setAreas(this.config().areas.map((a) => (a.id === id ? moved : a)), `move${id}`);
      return;
    }
    const d = this.draft();
    if (!d?.start) return;
    this.draft.set({ ...d, coords: d.shape === 'rect' ? rectFromDrag(d.start.x, d.start.y, p.x, p.y) : circleFromDrag(d.start.x, d.start.y, p.x, p.y, this.aspect()) });
  }

  protected onPointerUp(_event: PointerEvent): void {
    if (this.drag) { this.drag = undefined; return; }
    const d = this.draft();
    if (!d?.start) return;
    this.draft.set(undefined);
    const big = d.shape === 'rect' ? d.coords[2] > 0.5 && d.coords[3] > 0.5 : d.coords[2] > 0.5;
    if (big) this.addArea(d.shape, d.coords);
  }

  /** a double-click closes the polygon; its second click added a vertex already, which is dropped again */
  protected closePolygon(): void {
    const d = this.draft();
    if (d?.shape !== 'polygon') return;
    const coords = d.coords.slice(0, -2);
    this.draft.set(undefined);
    if (coords.length >= 6) this.addArea('polygon', coords);
  }

  protected onLoad(event: Event): void {
    const img = event.target as HTMLImageElement;
    if (img.naturalWidth && img.naturalHeight) this.aspect.set(img.naturalWidth / img.naturalHeight);
  }

  /************************************** keys and toolbar *********************************************** */
  protected step(direction: 'undo' | 'redo'): void {
    const next = direction === 'undo' ? undo(this.history()) : redo(this.history());
    if (next === this.history() || next.present === undefined) return;
    this.history.set(next);
    this.formData.set(next.present);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, ion-input, ion-textarea, ion-select, [contenteditable]')) return;
    if (event.key === 'Escape') {
      if (this.draft()) this.draft.set(undefined);
      else this.selectedId.set(undefined);
      return;
    }
    const area = this.selectedArea();
    if (area && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); this.removeArea(); return; }
    const by = event.shiftKey ? 2 : 0.5;
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] };
    if (area && nudge[event.key]) {
      event.preventDefault();
      const [dx, dy] = nudge[event.key];
      this.setAreas(this.config().areas.map((a) => (a.id === area.id ? moveArea(a, dx, dy) : a)), `nudge${area.id}`);
      return;
    }
    const key = historyKey(event);
    if (!key || event.defaultPrevented) return;
    event.preventDefault();
    this.step(key);
  }

  protected chooseDevice(value: unknown): void {
    const device = DEVICES.find((d) => d === value);
    if (device) this.device.set(device);
  }

  protected chooseTool(value: unknown): void {
    const tool = TOOLS.find((t) => t === value);
    if (!tool) return;
    this.draft.set(undefined);
    this.tool.set(tool);
  }

  protected errorsFor(field: string): string[] {
    return this.errors()[field] ?? [];
  }

  protected areaErrors(name: string): string[] {
    const index = this.selectedIndex();
    return index < 0 ? [] : this.errorsFor(`imagemap.a${index}.${name}`);
  }

  protected needsUrl(type: ButtonAction): boolean {
    return imageMapActionNeedsUrl(type);
  }

  protected points(coords: number[]): string {
    return polygonPoints(coords);
  }

  protected vertices(coords: number[]): { x: number; y: number }[] {
    const out: { x: number; y: number }[] = [];
    for (let i = 0; i + 1 < coords.length; i += 2) out.push({ x: coords[i], y: coords[i + 1] });
    return out;
  }

  /** the translated label of an option: `imagemap_editor_<group>_<value>` */
  protected label(group: string, value: string): string {
    const key = `imagemap_editor_${group}_${value}` as keyof ImageMapEditorI18n;
    const signal = this.i18n[key] as (() => string) | undefined;
    return signal ? signal() : value;
  }
}
