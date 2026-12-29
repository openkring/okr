import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonRow, IonSelect, IonSelectOption } from '@ionic/angular';

import { DEFAULT_NOTES, DEFAULT_TAGS, DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import { CategoryListModel, RoleName, UserModel, WhiteboardModel } from '@okr/shared-models';
import { CategorySelect, Checkbox, CheckboxI18n, Chips, ErrorNote, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, defaultItemName, hasRole } from '@okr/shared-util-core';

import { defaultBoardEditRole, WhiteboardI18n, whiteboardValidations } from '@okr/instruments-whiteboard-util';

/** A template option resolved by the store (key + already-translated label) for the select. */
export interface WhiteboardTemplateOption { key: string; label: string; }

/**
 * Pure metadata form for a whiteboard (name, description, template, rights, tags). The canvas itself is
 * edited on the editor page; this form is the create/rename detail (parent modal drives saving via
 * change-confirmation — no submit button here). Signal Forms + Vest per the `building-forms` skill.
 */
@Component({
  selector: 'okr-whiteboard-form',
  standalone: true,
  imports: [
    ErrorNote,
    TextInput, TextareaInput, Chips, Checkbox, CategorySelect,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonItem, IonLabel, IonSelect, IonSelectOption,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px; } }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <ion-item lines="none">
                    <ion-label>{{ i18n().chooseTemplate() }}</ion-label>
                    <ion-select [value]="templateKey()" [disabled]="isReadOnly()" interface="popover"
                                (ionChange)="onFieldChange('templateKey', $any($event).detail.value)">
                      @for (option of templateOptions(); track option.key) {
                        <ion-select-option [value]="option.key">{{ option.label }}</ion-select-option>
                      }
                    </ion-select>
                  </ion-item>
                </ion-col>
              </ion-row>
              @if (canRotate()) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [i18n]="rotatedI18n()" [checked]="rotated()" [toggle]="true" (checkedChange)="onRotatedChange($event)"
                      [showHelper]="true" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="rolesI18n()" [checked]="useRoles()" [toggle]="true" (checkedChange)="onUseRolesChange($event)"
                    [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              @if (useRoles()) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-cat-select [category]="viewRoles()" [selectedItemName]="roleNeeded()" (selectedItemNameChange)="onFieldChange('roleNeeded', $event)"
                      [withAll]="false" [fieldStyle]="true" [label]="i18n().roleNeeded_label()" [readOnly]="isReadOnly()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-cat-select [category]="editRoles()" [selectedItemName]="editRoleNeeded()" (selectedItemNameChange)="onFieldChange('editRoleNeeded', $event)"
                      [withAll]="false" [fieldStyle]="true" [label]="i18n().editRoleNeeded_label()" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>

        @if (hasRole('contentAdmin')) {
          <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
        }
        @if (hasRole('contentAdmin')) {
          <okr-textarea-input variant="card" [i18n]="descriptionI18n()" [value]="description()" (valueChange)="onFieldChange('description', $event)" [maxLength]="descriptionLength" [readOnly]="isReadOnly()" [errors]="descriptionErrors()" />
        }
      </form>
    }
  `,
})
export class WhiteboardForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly longNameLength = LONG_NAME_LENGTH;
  public readonly i18n = input.required<WhiteboardI18n>();
  public formData = model.required<WhiteboardModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly allTags = input(DEFAULT_TAGS);
  public readonly templateOptions = input<WhiteboardTemplateOption[]>([]);
  /** the roles the user may give as `roleNeeded` (`boardRoleOptions(roles, 'view', …)`) */
  public readonly viewRoles = input<CategoryListModel | undefined>();
  /** the roles the user may give as `editRoleNeeded` (`boardRoleOptions(roles, 'edit', …)`) */
  public readonly editRoles = input<CategoryListModel | undefined>();
  /** the board is turned by 90° on this device; not part of the board, the parent keeps it */
  public readonly rotated = model(false);
  /** offer to turn the board: only on a touch device and for a board that exists */
  public readonly canRotate = input(false);
  public readonly readOnly = input(true);
  public readonly showForm = input(true);

  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // The suite needs '', this.allTags(), which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: WhiteboardModel) =>
    whiteboardValidations(model, '', this.allTags());
  protected readonly whiteboardForm = form(this.formData, (path) =>
    validateVestTree(path, this.suiteWithContext as any),
  );


  // per-field Vest errors for the notes under each field. validateVestTree calls the suite
  // with the model alone, so this mirrors exactly what drives the form's validity.
  private readonly validationResult = vestErrors(this.whiteboardForm);
  protected descriptionErrors = computed(() => this.validationResult().getErrors('description'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  constructor() {
    effect(() => this.valid.emit(this.whiteboardForm().valid()));
  }

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly description = computed(() => this.formData()?.description ?? DEFAULT_NOTES);
  protected readonly tags = computed(() => this.formData()?.tags ?? DEFAULT_TAGS);
  protected readonly templateKey = computed(() => this.formData()?.templateKey ?? '');
  /** the board has its own rights (spec 1.239 §4.3); off = both absent = author, content managers and visibility as before */
  protected readonly useRoles = computed(() => !!this.formData()?.roleNeeded || !!this.formData()?.editRoleNeeded);
  protected readonly roleNeeded = computed(() => this.formData()?.roleNeeded ?? '');
  protected readonly editRoleNeeded = computed(() => this.formData()?.editRoleNeeded ?? '');

  protected rotatedI18n = computed(() => ({
    name: 'rotated',
    label: this.i18n().rotated_label(),
    helper: this.i18n().rotated_helper(),
  } as CheckboxI18n));

  protected rolesI18n = computed(() => ({
    name: 'useRoles',
    label: this.i18n().useRoles_label(),
    helper: this.i18n().useRoles_helper(),
  } as CheckboxI18n));

  protected nameI18n = computed(() => ({
    name: 'name',
    label: this.i18n().name_label(),
    placeholder: this.i18n().name_placeholder(),
    helper: this.i18n().name_helper(),
  } as TextInputI18n));

  protected descriptionI18n = computed(() => ({
    name: 'description',
    label: this.i18n().description_label(),
    placeholder: this.i18n().description_placeholder(),
  } as TextareaInputI18n));

  protected onFieldChange(fieldName: string, fieldValue: string | string[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue } as WhiteboardModel));
  }

  protected onRotatedChange(rotated: boolean): void {
    if (rotated === this.rotated()) return;
    this.dirty.emit(true);
    this.rotated.set(rotated);
  }

  /** On: both roles get a value the user may give (view 'registered' if offered; edit 'contentAdmin' if offered, else ''); off: both '' (absent). */
  protected onUseRolesChange(useRoles: boolean): void {
    if (useRoles === this.useRoles()) return;
    this.dirty.emit(true);
    this.formData.update((vm) => {
      const next = { ...vm } as WhiteboardModel;
      if (useRoles) {
        next.roleNeeded = defaultItemName(this.viewRoles(), 'registered') as RoleName;
        // never the first offered role (often 'registered' = every member edits): a wider choice is explicit (R22)
        next.editRoleNeeded = defaultBoardEditRole(this.editRoles());
      } else {
        // '' and not delete: the update merges, a dropped field would stay in the database; the rule reads '' as absent
        next.roleNeeded = '' as RoleName;
        next.editRoleNeeded = '' as RoleName;
      }
      return next;
    });
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
