import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { WhiteboardItem } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';

import { WhiteboardItemForm } from '@okr/instruments-whiteboard-ui';
import { WHITEBOARD_I18N_KEYS, WhiteboardI18n } from '@okr/instruments-whiteboard-util';
import { dismissOverlay } from '@okr/shared-util-angular';

/**
 * Per-item editor modal: edits a clone of one note/label/icon (name, description, link, colour) and can delete it. Edits
 * never touch the live board array, so the live Firestore stream keeps the board fresh underneath
 * (the grid instruments' D4 anti-pattern). Returns the edited item via `dismiss(item, 'confirm')`,
 * a deletion via `dismiss(null, 'delete')`; the store merges the result into the latest board.
 */
@Component({
  selector: 'okr-whiteboard-item-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, WhiteboardItemForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (itemData(); as item) {
        <okr-whiteboard-item-form
          [item]="item"
          (itemChange)="onItemChange($event)"
          [readOnly]="isReadOnly()"
          [i18n]="i18n"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
          (deleteClicked)="remove()"
        />
      }
    </ion-content>
  `,
})
export class WhiteboardItemEditModal {
  private readonly modalController = inject(ModalController);
  protected readonly i18n = inject(I18nService).translateAll(WHITEBOARD_I18N_KEYS) as WhiteboardI18n;

  public readonly item = input.required<WhiteboardItem>();
  public readonly readOnly = input(false);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  protected formDirty = signal(false);
  protected formValid = signal(false);
  public itemData = linkedSignal(() => this.editableCopy());

  protected readonly headerTitle = computed(() => {
    const isReadOnly = this.isReadOnly();
    switch (this.item().kind) {
      case 'drawing': return this.i18n.drawing();
      case 'label': return isReadOnly ? this.i18n.label_view() : this.i18n.label_edit();
      case 'icon': return isReadOnly ? this.i18n.icon_view() : this.i18n.icon_edit();
      default: return isReadOnly ? this.i18n.note_view() : this.i18n.note_edit();
    }
  });
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.changeConfirmation_cancel(),
    save: this.i18n.changeConfirmation_ok(),
  } as ChangeConfirmationI18n));

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.itemData(), 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.itemData.set(this.editableCopy());
  }

  public async remove(): Promise<void> {
    await dismissOverlay(this.modalController, null, 'delete');
  }

  /** A clone to edit; description and link are absent on older items. */
  private editableCopy(): WhiteboardItem {
    return { description: '', url: '', ...safeStructuredClone(this.item()) } as WhiteboardItem;
  }

  protected onItemChange(item: WhiteboardItem): void {
    this.itemData.set(item);
  }
}
