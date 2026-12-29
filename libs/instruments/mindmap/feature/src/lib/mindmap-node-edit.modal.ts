import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { MindmapNode } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { MindmapNodeForm } from '@okr/instruments-mindmap-ui';
import { MINDMAP_I18N_KEYS, MindmapI18n } from '@okr/instruments-mindmap-util';

/**
 * One topic of a mindmap: name, link, colour, note. Edits a copy and returns it via `dismiss(node, 'confirm')`, a
 * deletion via `dismiss(null, 'delete')`; the store puts the result into the map.
 */
@Component({
  selector: 'okr-mindmap-node-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, MindmapNodeForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: isReadOnly() ? i18n.node_view() : i18n.node_edit() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-mindmap-node-form
        [i18n]="i18n"
        [node]="nodeData()"
        (nodeChange)="nodeData.set($event)"
        [readOnly]="isReadOnly()"
        (dirty)="formDirty.set($event)"
        (valid)="formValid.set($event)"
        (deleteClicked)="remove()"
      />
    </ion-content>
  `,
})
export class MindmapNodeEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n: MindmapI18n = inject(I18nService).translateAll(MINDMAP_I18N_KEYS);

  public readonly node = input.required<MindmapNode>();
  public readonly readOnly = input(false);

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly nodeData = linkedSignal(() => ({ ...this.node() }));

  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  protected async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.nodeData(), 'confirm');
  }

  protected cancel(): void {
    this.formDirty.set(false);
    this.nodeData.set({ ...this.node() });
  }

  protected async remove(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'delete');
  }
}
