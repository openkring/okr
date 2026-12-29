import { Component, computed, input, output } from '@angular/core';
import { IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';

import { DrawingOrientation } from '@okr/instruments-vectordraw-util';

import { DrawingAction, DrawingDash, DrawingProps, DrawingTool, FONT_SIZES, GRID_SIZES, STROKE_WIDTHS } from './drawing-tools';
import { DrawingUiI18n } from './drawing-ui-i18n';

interface ToolButton { id: DrawingTool; icon: string; label: keyof DrawingUiI18n }
interface ActionButton { id: DrawingAction; icon: string; label: keyof DrawingUiI18n; needsSelection?: boolean }

const TOOLS: ToolButton[] = [
  { id: 'select', icon: 'navigate', label: 'tool_select' },
  { id: 'pen', icon: 'edit', label: 'tool_pen' },
  { id: 'eraser', icon: 'cancel', label: 'tool_eraser' },
  { id: 'line', icon: 'remove', label: 'tool_line' },
  { id: 'arrow', icon: 'arrow-forward', label: 'tool_arrow' },
  { id: 'rect', icon: 'square', label: 'tool_rect' },
  { id: 'ellipse', icon: 'circle', label: 'tool_ellipse' },
  { id: 'polygon', icon: 'star-outline', label: 'tool_polygon' },
  { id: 'text', icon: 'text', label: 'tool_text' },
  { id: 'image', icon: 'image', label: 'tool_image' },
];

const OBJECT_ACTIONS: ActionButton[] = [
  { id: 'duplicate', icon: 'copy', label: 'action_duplicate', needsSelection: true },
  { id: 'front', icon: 'arrow-up', label: 'action_front', needsSelection: true },
  { id: 'back', icon: 'arrow-down', label: 'action_back', needsSelection: true },
  { id: 'group', icon: 'albums', label: 'action_group', needsSelection: true },
  { id: 'ungroup', icon: 'apps', label: 'action_ungroup', needsSelection: true },
  { id: 'delete', icon: 'trash', label: 'action_delete', needsSelection: true },
];

const VIEW_ACTIONS: ActionButton[] = [
  { id: 'zoomOut', icon: 'remove-circle', label: 'action_zoomOut' },
  { id: 'zoomIn', icon: 'add-circle', label: 'action_zoomIn' },
  { id: 'fit', icon: 'expand', label: 'action_fit' },
];

const ORIENTATIONS: { id: DrawingOrientation; label: keyof DrawingUiI18n }[] = [
  { id: 'landscape', label: 'action_landscape' },
  { id: 'portrait', label: 'action_portrait' },
];

/**
 * Tools and properties of the drawing editor (spec 1.239 §7.2). Presentational: the state comes in as
 * inputs, every change goes out as `toolChange`, `propChange` or `action`. Hit targets are at least 44 px.
 */
@Component({
  selector: 'okr-drawing-toolbar',
  standalone: true,
  imports: [IonIcon, SvgIconPipe],
  styles: [`
    :host { display: block; background: var(--ion-toolbar-background, var(--ion-color-light)); border-bottom: 1px solid var(--ion-color-light-shade); }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; padding: 4px; }
    .group { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; }
    button { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; padding: 0 8px;
      border: 0; border-radius: 8px; background: transparent; color: var(--ion-text-color); font: inherit; cursor: pointer; touch-action: manipulation; }
    button:hover:not(:disabled) { background: var(--ion-color-light-shade); }
    button.active { background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); }
    button:disabled { opacity: .35; cursor: default; }
    ion-icon { font-size: 22px; }
    label { display: inline-flex; align-items: center; gap: 4px; min-height: 44px; font-size: .85rem; }
    input[type=color] { width: 44px; height: 44px; padding: 2px; border: 0; background: transparent; cursor: pointer; }
    input[type=checkbox] { width: 24px; height: 24px; }
    input[type=range] { width: 96px; min-height: 44px; }
    select { min-height: 44px; border-radius: 8px; border: 1px solid var(--ion-color-medium); background: transparent; color: inherit; font: inherit; padding: 0 6px; }
    .page { box-sizing: border-box; border: 2px solid currentColor; border-radius: 2px; }
    .page.landscape { width: 22px; height: 15px; }
    .page.portrait { width: 15px; height: 22px; }
    .sep { width: 1px; align-self: stretch; background: var(--ion-color-light-shade); }
  `],
  template: `
    <div class="bar" role="toolbar">
      <div class="group">
        @for (t of tools; track t.id) {
          <button type="button" [class.active]="tool() === t.id" [attr.aria-pressed]="tool() === t.id"
            [attr.aria-label]="label(t.label)" [title]="label(t.label)" (click)="toolChange.emit(t.id)">
            <ion-icon src="{{ t.icon | svgIcon }}" aria-hidden="true" />
          </button>
        }
      </div>
      <span class="sep"></span>
      <div class="group">
        <button type="button" [disabled]="!canUndo()" [attr.aria-label]="i18n().action_undo()" [title]="i18n().action_undo()" (click)="action.emit('undo')">
          <ion-icon src="{{ 'undo' | svgIcon }}" aria-hidden="true" />
        </button>
        <button type="button" [disabled]="!canRedo()" [attr.aria-label]="i18n().action_redo()" [title]="i18n().action_redo()" (click)="action.emit('redo')">
          <ion-icon src="{{ 'redo' | svgIcon }}" aria-hidden="true" />
        </button>
      </div>
      <span class="sep"></span>
      <div class="group">
        <label [title]="i18n().prop_stroke()">
          <ion-icon src="{{ 'color' | svgIcon }}" aria-hidden="true" />
          <input type="color" [attr.aria-label]="i18n().prop_stroke()" [value]="props().stroke" (input)="emitProp('stroke', $any($event.target).value)" />
        </label>
        <label [title]="i18n().prop_fill()">
          <ion-icon src="{{ 'format-fill-color' | svgIcon }}" aria-hidden="true" />
          <input type="color" [attr.aria-label]="i18n().prop_fill()" [value]="props().fill || '#ffffff'" (input)="emitProp('fill', $any($event.target).value)" />
        </label>
        <label>
          <input type="checkbox" [checked]="!props().fill" (change)="emitProp('fill', $any($event.target).checked ? '' : '#ffffff')" />
          {{ i18n().prop_noFill() }}
        </label>
        <select [attr.aria-label]="i18n().prop_strokeWidth()" [title]="i18n().prop_strokeWidth()" (change)="emitProp('strokeWidth', +$any($event.target).value)">
          @for (w of strokeWidths; track w) { <option [value]="w" [selected]="w === props().strokeWidth">{{ w }} px</option> }
        </select>
        <select [attr.aria-label]="i18n().prop_dash()" [title]="i18n().prop_dash()" (change)="emitProp('dash', $any($event.target).value)">
          @for (d of dashes(); track d.id) { <option [value]="d.id" [selected]="d.id === props().dash">{{ d.label }}</option> }
        </select>
        <label [title]="i18n().prop_opacity()">
          <input type="range" min="0.1" max="1" step="0.1" [attr.aria-label]="i18n().prop_opacity()" [value]="props().opacity"
            (change)="emitProp('opacity', +$any($event.target).value)" />
        </label>
        <select [attr.aria-label]="i18n().prop_fontSize()" [title]="i18n().prop_fontSize()" (change)="emitProp('fontSize', +$any($event.target).value)">
          @for (s of fontSizes; track s) { <option [value]="s" [selected]="s === props().fontSize">{{ s }}</option> }
        </select>
      </div>
      <span class="sep"></span>
      <div class="group">
        @for (a of objectActions; track a.id) {
          <button type="button" [disabled]="!hasSelection()" [attr.aria-label]="label(a.label)" [title]="label(a.label)" (click)="action.emit(a.id)">
            <ion-icon src="{{ a.icon | svgIcon }}" aria-hidden="true" />
          </button>
        }
      </div>
      <span class="sep"></span>
      <div class="group">
        <button type="button" [class.active]="props().snap" [attr.aria-pressed]="props().snap" [attr.aria-label]="i18n().prop_snap()"
          [title]="i18n().prop_snap()" (click)="emitProp('snap', !props().snap)">
          <ion-icon src="{{ 'grid' | svgIcon }}" aria-hidden="true" />
        </button>
        @if (props().snap) {
          <select [attr.aria-label]="i18n().prop_gridSize()" [title]="i18n().prop_gridSize()" (change)="emitProp('gridSize', +$any($event.target).value)">
            @for (g of gridSizes; track g) { <option [value]="g" [selected]="g === props().gridSize">{{ g }}</option> }
          </select>
        }
        @for (a of viewActions; track a.id) {
          <button type="button" [attr.aria-label]="label(a.label)" [title]="label(a.label)" (click)="action.emit(a.id)">
            <ion-icon src="{{ a.icon | svgIcon }}" aria-hidden="true" />
          </button>
        }
      </div>
      <span class="sep"></span>
      <div class="group">
        @for (o of orientations; track o.id) {
          <button type="button" [class.active]="orientation() === o.id" [attr.aria-pressed]="orientation() === o.id" [disabled]="!orientation()"
            [attr.aria-label]="label(o.label)" [title]="label(o.label)" (click)="action.emit(o.id)">
            <span class="page" [class]="o.id" aria-hidden="true"></span>
          </button>
        }
      </div>
    </div>
  `,
})
export class DrawingToolbar {
  public readonly tool = input.required<DrawingTool>();
  public readonly props = input.required<DrawingProps>();
  public readonly canUndo = input(false);
  public readonly canRedo = input(false);
  public readonly hasSelection = input(false);
  /** the page orientation; undefined for a square page, which cannot be turned */
  public readonly orientation = input<DrawingOrientation | undefined>();
  public readonly i18n = input.required<DrawingUiI18n>();

  public readonly toolChange = output<DrawingTool>();
  public readonly propChange = output<Partial<DrawingProps>>();
  public readonly action = output<DrawingAction>();

  protected readonly tools = TOOLS;
  protected readonly objectActions = OBJECT_ACTIONS;
  protected readonly viewActions = VIEW_ACTIONS;
  protected readonly orientations = ORIENTATIONS;
  protected readonly strokeWidths = STROKE_WIDTHS;
  protected readonly fontSizes = FONT_SIZES;
  protected readonly gridSizes = GRID_SIZES;
  protected readonly dashes = computed<{ id: DrawingDash; label: string }[]>(() => [
    { id: 'solid', label: this.i18n().prop_dash_solid() },
    { id: 'dashed', label: this.i18n().prop_dash_dashed() },
    { id: 'dotted', label: this.i18n().prop_dash_dotted() },
  ]);

  protected label(key: keyof DrawingUiI18n): string {
    return this.i18n()[key]();
  }

  protected emitProp<K extends keyof DrawingProps>(key: K, value: DrawingProps[K]): void {
    this.propChange.emit({ [key]: value } as Partial<DrawingProps>);
  }
}
