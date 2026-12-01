import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { NAME_LENGTH } from '@okr/shared-constants';
import { RoleName, UserModel } from '@okr/shared-models';
import { Checkbox, CheckboxGroup, CheckboxGroupI18n, CheckboxI18n, Chips, ErrorNote, StringSelect, StringSelectI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean, hasRole } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { DocumentI18n, FileViewFormModel, FileViewMode, fileViewValidations } from '@okr/content-document-util';

/**
 * The settings of a file view (spec 1.189 §3.5): start folder, preset filters, presentation — and, when a
 * view is published, its title, who sees the menu row and under which menu it goes. Presentational: the
 * parent modal (or the section editor) owns saving. Options arrive as parallel name/label arrays, the
 * labels already translated.
 */
@Component({
  selector: 'okr-file-view-form',
  standalone: true,
  imports: [TextInput, StringSelect, CheckboxGroup, Checkbox, Chips, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if (mode() !== 'section') {
                <ion-row>
                  <ion-col size="12">
                    <okr-text-input [i18n]="titleI18n()" [value]="formData().title"
                      (valueChange)="onFieldChange('title', $event)"
                      [autofocus]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                    <okr-error-note [errors]="titleErrors()" />
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12" size-md="6">
                  @if (folderNames().length > 0) {
                    <okr-string-select [i18n]="folderSelectI18n()" [selectedString]="formData().folder"
                      (selectedStringChange)="onFieldChange('folder', $event)"
                      [stringList]="folderNames()" [labels]="folderLabels()" [readOnly]="isReadOnly()" />
                  } @else {
                    <!-- no folder list (section editor): the folder okey is typed, 'root' = all files -->
                    <okr-text-input [i18n]="folderTextI18n()" [value]="formData().folder"
                      (valueChange)="onFieldChange('folder', $event)"
                      [autofocus]="mode() === 'section'" [maxLength]="nameLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                  }
                  <okr-error-note [errors]="folderErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="formData().namePattern"
                    (valueChange)="onFieldChange('namePattern', $event)"
                    [maxLength]="nameLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                  <okr-error-note [errors]="namePatternErrors()" />
                </ion-col>
              </ion-row>
              @if (typeNames().length > 0) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox-group [i18n]="typesI18n()" [selectedStrings]="formData().types"
                      (selectedStringsChange)="onFieldChange('types', $event)"
                      [stringList]="typeNames()" [labels]="typeLabels()" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="gridI18n()" [checked]="formData().grid"
                    (checkedChange)="onFieldChange('grid', $event)" [readOnly]="isReadOnly()" [showHelper]="true" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="filterBarI18n()" [checked]="formData().showFilterBar"
                    (checkedChange)="onFieldChange('showFilterBar', $event)" [readOnly]="isReadOnly()" [showHelper]="true" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="lockI18n()" [checked]="formData().lockToFolder"
                    (checkedChange)="onFieldChange('lockToFolder', $event)" [readOnly]="isReadOnly()" [showHelper]="true" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="recursiveI18n()" [checked]="formData().recursive"
                    (checkedChange)="onFieldChange('recursive', $event)" [readOnly]="isReadOnly()" [showHelper]="true" />
                </ion-col>
              </ion-row>
              @if (mode() === 'publish') {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-string-select [i18n]="menuI18n()" [selectedString]="formData().parentMenu"
                      (selectedStringChange)="onFieldChange('parentMenu', $event)"
                      [stringList]="menuNames()" [labels]="menuLabels()" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="parentMenuErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-checkbox [i18n]="adminOnlyI18n()" [checked]="formData().adminOnly"
                      (checkedChange)="onFieldChange('adminOnly', $event)" [readOnly]="isReadOnly()" [showHelper]="true" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <!-- guarded, always last -->
        @if (hasRole('contentAdmin')) {
          <okr-chips chipName="tag" [storedChips]="formData().tags" (storedChipsChange)="onFieldChange('tags', $event)"
            [allChips]="allTags()" [readOnly]="isReadOnly()" [showTitle]="true" />
        }
      </form>
    }
  `,
})
export class FileViewForm {
  // inputs
  public readonly i18n = input.required<DocumentI18n>();
  public formData = model.required<FileViewFormModel>();
  public readonly mode = input<FileViewMode>('section');
  public readonly currentUser = input<UserModel | undefined>();
  /** start-folder options (okeys, 'root' first) and their labels; empty = the folder is typed */
  public readonly folderNames = input<string[]>([]);
  public readonly folderLabels = input<string[]>([]);
  /** document_type items and their translated labels */
  public readonly typeNames = input<string[]>([]);
  public readonly typeLabels = input<string[]>([]);
  /** publish only: menu names and their translated labels */
  public readonly menuNames = input<string[]>([]);
  public readonly menuLabels = input<string[]>([]);
  public readonly allTags = input('');
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // the suite needs the mode, which validateVestTree does not pass: bridge through a closure, once
  private readonly suiteWithMode = (model: FileViewFormModel) => fileViewValidations(model, this.mode());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly viewForm = form(this.formData, (path) => validateVestTree(path, this.suiteWithMode as any));
  private readonly validationResult = vestErrors(this.viewForm);
  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly folderErrors = computed(() => this.validationResult().getErrors('folder'));
  protected readonly namePatternErrors = computed(() => this.validationResult().getErrors('namePattern'));
  protected readonly parentMenuErrors = computed(() => this.validationResult().getErrors('parentMenu'));

  constructor() {
    effect(() => this.valid.emit(this.viewForm().valid()));
  }

  /** kept in step with the cap the Vest suite enforces on title and namePattern */
  protected readonly nameLength = NAME_LENGTH;
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // per-field i18n
  protected readonly titleI18n = computed(() => ({
    name: 'title', label: this.i18n().view_title_label(), placeholder: '', helper: this.i18n().view_title_helper(),
  } as TextInputI18n));
  protected readonly folderSelectI18n = computed(() => ({
    name: 'folder', label: this.i18n().view_folder_label(), helper: this.i18n().view_folder_helper(),
  } as StringSelectI18n));
  protected readonly folderTextI18n = computed(() => ({
    name: 'folder', label: this.i18n().view_folder_label(), placeholder: 'root', helper: this.i18n().view_folder_helper(),
  } as TextInputI18n));
  protected readonly nameI18n = computed(() => ({
    name: 'namePattern', label: this.i18n().view_name_label(), placeholder: this.i18n().view_name_placeholder(),
    helper: this.i18n().view_name_helper(),
  } as TextInputI18n));
  protected readonly typesI18n = computed(() => ({
    name: 'types', label: this.i18n().view_types_label(), helper: this.i18n().view_types_helper(),
  } as CheckboxGroupI18n));
  protected readonly gridI18n = computed(() => this.checkboxI18n('grid', this.i18n().view_grid_label(), this.i18n().view_grid_helper()));
  protected readonly filterBarI18n = computed(() => this.checkboxI18n('showFilterBar', this.i18n().view_filterbar_label(), this.i18n().view_filterbar_helper()));
  protected readonly lockI18n = computed(() => this.checkboxI18n('lockToFolder', this.i18n().view_lock_label(), this.i18n().view_lock_helper()));
  protected readonly recursiveI18n = computed(() => this.checkboxI18n('recursive', this.i18n().view_recursive_label(), this.i18n().view_recursive_helper()));
  protected readonly adminOnlyI18n = computed(() => this.checkboxI18n('adminOnly', this.i18n().view_admin_only_label(), this.i18n().view_admin_only_helper()));
  protected readonly menuI18n = computed(() => ({
    name: 'parentMenu', label: this.i18n().view_menu_label(), helper: this.i18n().view_menu_helper(),
  } as StringSelectI18n));

  protected onFieldChange(fieldName: keyof FileViewFormModel, fieldValue: string | string[] | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  private checkboxI18n(name: string, label: string, helper: string): CheckboxI18n {
    return { name, label, helper };
  }
}
