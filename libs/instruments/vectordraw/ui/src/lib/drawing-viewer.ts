import { Component, computed, inject, input, output, resource } from '@angular/core';
import { Capacitor } from '@capacitor/core';
import { IonIcon } from '@ionic/angular';

import { OfflineFolderService } from '@okr/content-document-data-access';

import { SvgIconPipe } from '@okr/shared-pipes';
import { ImgDirective } from '@okr/shared-ui';
import { resourceParams } from '@okr/shared-util-angular';

import { DrawingUiI18n } from './drawing-ui-i18n';

/** `DocumentModel.type` of a drawing version (`DRAWING_DOCUMENT_TYPE` in the data-access lib). */
const DRAWING_TYPE = 'drawing';

/**
 * Read-only rendition of a drawing (spec 1.239 §7.3): shows the stored SVG as an image and never loads
 * Fabric — keep it that way, this is what public pages and boards with many drawings render.
 * With `canEdit` an edit button appears; a tap emits `edit` and the consumer swaps in the editor.
 * Given the current version's `documentKey` and the storage path of its SVG (`svgPath`, derived by the consumer from
 * the drawing itself), it shows the device copy of a folder pinned offline (§12) — only when the copy is a drawing
 * SVG downloaded from exactly that path (S22) — and falls back to `svgUrl` if the copy cannot be read.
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
    @if (src()) {
      <img okrImg [src]="src()" [fallback]="fallback()" [alt]="i18n().viewer_alt()" />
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
  /** key of the current version's document; with `svgPath` it enables the offline copy */
  public readonly documentKey = input<string>();
  /** storage path of the current version's SVG: the offline copy is used only when it was downloaded from it */
  public readonly svgPath = input<string>();
  public readonly canEdit = input(false);
  public readonly i18n = input.required<DrawingUiI18n>();

  public readonly edit = output<void>();

  /** The offline folders exist only in the native apps (spec 1.237); the web never asks for the service. */
  private readonly offlineFolders = Capacitor.isNativePlatform() ? inject(OfflineFolderService) : undefined;
  private readonly offlineCopy = resource({
    // primitives, value-compared: an index write about other documents does not reload the image
    params: resourceParams(() => {
      const docKey = this.documentKey();
      const svgPath = this.svgPath();
      const service = this.offlineFolders;
      if (!docKey || !svgPath || !service?.enabled()) return undefined;
      const entry = service.entry(docKey);
      const bound = !!entry && entry.model.type === DRAWING_TYPE && entry.storedFormat === 'svg' && entry.path === svgPath;
      return bound ? { docKey, storedAt: entry.storedAt } : undefined;
    }),
    loader: async ({ params }) => {
      const uri = await this.offlineFolders?.localUri(params.docKey, 'svg');
      return uri ? Capacitor.convertFileSrc(uri) : undefined;
    },
  });
  private readonly localSrc = computed(() => (this.offlineCopy.hasValue() ? this.offlineCopy.value() : undefined));
  protected readonly src = computed(() => this.localSrc() || this.svgUrl());
  protected readonly fallback = computed(() => (this.localSrc() ? this.svgUrl() || undefined : undefined));

  protected onEdit(): void {
    if (this.canEdit()) this.edit.emit();
  }
}
