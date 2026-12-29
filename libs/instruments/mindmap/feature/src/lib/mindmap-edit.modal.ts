import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { CategoryListModel, MindmapModel, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { coerceBoolean, safeStructuredClone } from '@okr/shared-util-core';
import { I18nService } from '@okr/shared-i18n';

import { MINDMAP_I18N_KEYS } from '@okr/instruments-mindmap-util';
import { MindmapForm } from '@okr/instruments-mindmap-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

/**
 * The details of a mindmap (name, description, who may view it). The topics are edited on the map itself. Does not
 * inject the store (no store-DI contract).
 */
@Component({
  selector: 'okr-mindmap-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, MindmapForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: title() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as data) {
        <okr-mindmap-form
          [i18n]="i18n"
          [formData]="data"
          [viewRoles]="viewRoles()"
          (formDataChange)="onFormDataChange($event)"
          [showForm]="showForm()"
          [readOnly]="isReadOnly()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class MindmapEditModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nService = inject(I18nService);

  public readonly mindmap = input.required<MindmapModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly tags = input('');
  /** the roles the user may give as `visibility` (`boardRoleOptions`, spec 1.239 R5) */
  public readonly viewRoles = input<CategoryListModel | undefined>();
  public readonly tenantId = input.required<string>();
  public readonly readOnly = input(true);

  protected readonly i18n = this.i18nService.translateAll(MINDMAP_I18N_KEYS);

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected formDirty = signal(false);
  protected formValid = signal(false);
  protected showForm = signal(true);
  public formData = linkedSignal(() => safeStructuredClone(this.mindmap()));

  protected readonly title = computed(() => (this.isReadOnly() ? this.i18n.view_label() : (this.mindmap().name || this.i18n.create_label())));
  protected readonly showConfirmation = computed(() => this.formValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.i18n.cancel(), save: this.i18n.save() } as ChangeConfirmationI18n));

  protected onFormDataChange(data: MindmapModel): void {
    this.formData.set(data);
  }

  public async save(): Promise<void> {
    await dismissOverlay(this.modalController, this.formData(), 'confirm');
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.formData.set(safeStructuredClone(this.mindmap()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }
}
