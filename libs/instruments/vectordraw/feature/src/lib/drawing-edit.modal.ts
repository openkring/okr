import { Component, computed, inject, input, linkedSignal, signal } from '@angular/core';
import { IonContent, ModalController } from '@ionic/angular';

import { I18nService } from '@okr/shared-i18n';
import { CategoryListModel, DEFAULT_EDIT_ROLE, DrawingModel, RoleName } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { coerceBoolean } from '@okr/shared-util-core';

import { DRAWING_I18N_KEYS, DrawingFormData, DrawingI18n } from '@okr/instruments-vectordraw-util';
import { DrawingForm } from '@okr/instruments-vectordraw-ui';

import { DRAWING_FEATURE_I18N_KEYS, DrawingFeatureI18n } from './drawing-feature-i18n';

function toFormData(drawing: DrawingModel): DrawingFormData {
  return {
    name: drawing.name ?? '',
    width: drawing.width ?? 1600,
    height: drawing.height ?? 900,
    roleNeeded: drawing.roleNeeded ?? 'registered',
    editRoleNeeded: drawing.editRoleNeeded ?? DEFAULT_EDIT_ROLE,
  };
}

/**
 * Name, size and rights of a drawing. Dismisses with the changed `DrawingModel` and role 'confirm';
 * the opener (`DrawingStore`) writes it. Injects no store: the store opens this modal (dynamic import).
 */
@Component({
  selector: 'okr-drawing-edit-modal',
  standalone: true,
  imports: [Header, ChangeConfirmation, DrawingForm, IonContent],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [isModal]="true" />
    @if (showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      @if (formData(); as formData) {
        <okr-drawing-form
          [formData]="formData" (formDataChange)="onFormDataChange($event)"
          [i18n]="formI18n"
          [viewRoles]="viewRoles()"
          [editRoles]="editRoles()"
          [readOnly]="isReadOnly()"
          [sizeReadOnly]="sizeReadOnly()"
          [showForm]="showForm()"
          (dirty)="formDirty.set($event)"
          (valid)="formValid.set($event)"
        />
      }
    </ion-content>
  `,
})
export class DrawingEditModal {
  private readonly modalController = inject(ModalController);
  private readonly i18nService = inject(I18nService);
  protected readonly formI18n = this.i18nService.translateAll(DRAWING_I18N_KEYS) as DrawingI18n;
  protected readonly i18n = this.i18nService.translateAll(DRAWING_FEATURE_I18N_KEYS) as DrawingFeatureI18n;

  // inputs
  public readonly drawing = input.required<DrawingModel>();
  /** the roles the user may assign (`drawingRoleOptions`): no public view role without content manager rights,
   * no edit role the user does not hold (spec 1.239 R5) */
  public readonly viewRoles = input<CategoryListModel | undefined>();
  public readonly editRoles = input<CategoryListModel | undefined>();
  public readonly readOnly = input(true);
  /** the size is fixed once a version exists (changing it would not resize the content) */
  public readonly sizeReadOnly = input(false);

  protected readonly formDirty = signal(false);
  protected readonly formValid = signal(false);
  protected readonly formData = linkedSignal(() => toFormData(this.drawing()));
  protected readonly showForm = signal(true);
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly showConfirmation = computed(() => !this.isReadOnly() && this.formValid() && this.formDirty());

  protected readonly headerTitle = computed(() => {
    if (this.isReadOnly()) return this.i18n.modal_view();
    return this.drawing().okey ? this.i18n.modal_update() : this.i18n.modal_create();
  });
  protected readonly changeConfirmationI18n = computed(() => ({
    cancel: this.i18n.cancel(),
    save: this.i18n.modal_save(),
  } as ChangeConfirmationI18n));

  protected onFormDataChange(formData: DrawingFormData): void {
    this.formData.set(formData);
  }

  public async save(): Promise<void> {
    const data = this.formData();
    const drawing: DrawingModel = {
      ...this.drawing(),
      name: data.name.trim(),
      width: Number(data.width),
      height: Number(data.height),
      roleNeeded: data.roleNeeded as RoleName,
      editRoleNeeded: data.editRoleNeeded as RoleName,
    };
    await dismissOverlay(this.modalController, drawing, 'confirm');
  }

  public cancel(): void {
    this.formDirty.set(false);
    this.formData.set(toFormData(this.drawing()));
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);   // fresh form → clears stale Vest state
  }
}
