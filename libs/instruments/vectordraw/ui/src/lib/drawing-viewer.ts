import { Component, input, output } from '@angular/core';
import { IonIcon } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective } from '@okr/shared-ui';

import { DrawingUiI18n } from './drawing-ui-i18n';

/**
 * Read-only rendition of a drawing (spec 1.239 §7.3): shows the stored SVG as an image and never loads
 * Fabric — keep it that way, this is what public pages and boards with many drawings render.
 * With `canEdit` an edit button appears; a tap emits `edit` and the consumer swaps in the editor.
 */
@Component({
  selector: 'okr-drawing-viewer',
  standalone: true,
  imports: [IonIcon, SvgIconPipe, ImgDirective],
  styles: [`
    :host { display: block; position: relative; }
    img { width: 100%; height: auto; }
    button { position: absolute; top: 8px; right: 8px; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      min-width: 44px; min-height: 44px; padding: 0 12px; border: 0; border-radius: 22px; font: inherit; cursor: pointer;
      background: var(--ion-color-primary); color: var(--ion-color-primary-contrast); box-shadow: 0 1px 4px rgba(0, 0, 0, .25); }
    ion-icon { font-size: 20px; }
  `],
  template: `
    @if (svgUrl()) {
      <img okrImg [src]="svgUrl()" [alt]="i18n().viewer_alt()" />
    }
    @if (canEdit()) {
      <button type="button" [attr.aria-label]="i18n().viewer_edit()" (click)="onEdit()">
        <ion-icon src="{{ 'edit' | svgIcon }}" aria-hidden="true" />
        <span>{{ i18n().viewer_edit() }}</span>
      </button>
    }
  `,
})
export class DrawingViewer {
  public readonly svgUrl = input.required<string>();
  public readonly canEdit = input(false);
  public readonly i18n = input.required<DrawingUiI18n>();

  public readonly edit = output<void>();

  protected onEdit(): void {
    if (this.canEdit()) this.edit.emit();
  }
}
