import { Component, computed, effect, input, model, output, Signal, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonIcon, IonItem, IonLabel, IonRow } from '@ionic/angular';

import { DESCRIPTION_LENGTH } from '@okr/shared-constants';
import { ColorIonic } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import {
  Checkbox, CheckboxI18n, ErrorNote, FileInput, FileInputI18n, PasswordInput, PasswordInputI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, type FileSource } from '@okr/shared-util-core';
import {
  cardNumberLooksWrong, ITEM_FIELDS, PFX, VAULT_CUSTOM_LABEL_LENGTH, VAULT_FIELD_LENGTH, VAULT_MAX_CUSTOM_FIELDS, VAULT_TITLE_LENGTH, VaultI18n, VaultItemFormModel, vaultItemValidations,
} from '@okr/security-vault-util';

import { PasswordGenerator } from './password-generator';

/** fields that hold more than one line */
const LONG_FIELDS = new Set(['text', 'description', 'address']);

interface FieldView {
  key: string;
  concealed: boolean;
  long: boolean;
  value: string;
  label: string;
}

/**
 * The one form of a vault item. Its fields come from ITEM_FIELDS for the item's type; title, favourite,
 * categories and notes are common to all. A document picks its file here; the store encrypts and
 * uploads it on save. No submit button: the parent modal drives saving through the banner.
 */
@Component({
  selector: 'okr-vault-item-form',
  standalone: true,
  imports: [
    SvgIconPipe, TextInput, PasswordInput, TextareaInput, Checkbox, FileInput, ErrorNote, PasswordGenerator,
    IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonButton, IonIcon, IonItem, IonLabel,
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="8">
                  <okr-text-input [i18n]="titleI18n()" [value]="title()" (valueChange)="onFieldChange('title', $event)"
                    [autofocus]="true" [maxLength]="titleLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="titleErrors()" />
                </ion-col>
                <ion-col size="12" size-md="4">
                  <okr-checkbox [checked]="favorite()" (checkedChange)="onFieldChange('favorite', $event)"
                    [i18n]="favoriteI18n()" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              <ion-row>
                @for (f of fieldViews(); track f.key) {
                  <ion-col size="12" [sizeMd]="f.long ? '12' : '6'">
                    @if (f.concealed) {
                      <okr-password-input [i18n]="passwordI18n(f)" [value]="f.value" (valueChange)="onValueChange(f.key, $event)"
                        [maxLength]="fieldLength" [copyable]="false" [showHelper]="false" autocomplete="new-password" />
                      <okr-error-note [errors]="errorsOf(f.key)" />
                      @if (f.key === 'password' && !isReadOnly()) {
                        <ion-button fill="clear" size="small" (click)="showGenerator.set(!showGenerator())">
                          <ion-icon slot="start" src="{{ 'shuffle' | svgIcon }}" />
                          {{ i18n().generator_title() }}
                        </ion-button>
                        @if (showGenerator()) {
                          <okr-password-generator [i18n]="i18n()" (used)="useGenerated($event)" />
                        }
                      }
                    } @else if (f.long) {
                      <okr-textarea-input [i18n]="textareaI18n(f)" [value]="f.value" (valueChange)="onValueChange(f.key, $event)"
                        [maxLength]="fieldLength" [errors]="errorsOf(f.key)" [readOnly]="isReadOnly()" />
                    } @else {
                      <okr-text-input [i18n]="textI18n(f)" [value]="f.value" (valueChange)="onValueChange(f.key, $event)"
                        [maxLength]="fieldLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="errorsOf(f.key)" />
                    }
                    @if (f.key === 'number' && cardWarning()) {
                      <okr-error-note [errors]="cardWarningMessages" [color]="warningColor" />
                    }
                  </ion-col>
                }
              </ion-row>
              @for (c of customFields(); track $index; let i = $index) {
                <ion-row>
                  <ion-col size="12" size-md="4">
                    <okr-text-input [i18n]="customLabelI18n()" [value]="c.label" (valueChange)="onCustomChange(i, 'label', $event)"
                      [maxLength]="customLabelLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="errorsOfCustom(i, 'label')" />
                  </ion-col>
                  <ion-col size="12" size-md="8">
                    @if (c.concealed) {
                      <okr-password-input [i18n]="customValueI18n()" [value]="c.value" (valueChange)="onCustomChange(i, 'value', $event)"
                        [maxLength]="fieldLength" [copyable]="false" [showHelper]="false" autocomplete="new-password" />
                    } @else {
                      <okr-text-input [i18n]="customValueI18n()" [value]="c.value" (valueChange)="onCustomChange(i, 'value', $event)"
                        [maxLength]="fieldLength" [readOnly]="isReadOnly()" />
                    }
                    <okr-error-note [errors]="errorsOfCustom(i, 'value')" />
                    @if (!isReadOnly()) {
                      <ion-button fill="clear" size="small" (click)="onCustomChange(i, 'concealed', !c.concealed)">
                        <ion-icon slot="start" src="{{ (c.concealed ? 'eye-on' : 'eye-off') | svgIcon }}" />
                        {{ i18n().item_customConcealed() }}
                      </ion-button>
                      <ion-button fill="clear" size="small" color="danger" (click)="removeCustom(i)">
                        <ion-icon slot="start" src="{{ 'trash' | svgIcon }}" />
                        {{ i18n().item_customRemove() }}
                      </ion-button>
                    }
                  </ion-col>
                </ion-row>
              }
              @if (!isReadOnly()) {
                <ion-row>
                  <ion-col size="12">
                    <okr-error-note [errors]="customErrors()" />
                    @if (customFields().length < maxCustomFields) {
                      <ion-button fill="clear" size="small" (click)="addCustom()">
                        <ion-icon slot="start" src="{{ 'add' | svgIcon }}" />
                        {{ i18n().item_customAdd() }}
                      </ion-button>
                    }
                  </ion-col>
                </ion-row>
              }
              @if (isDocument()) {
                <ion-row>
                  <ion-col size="12">
                    @if (currentFileName(); as name) {
                      <ion-item lines="none">
                        <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
                        <ion-label>{{ name }}</ion-label>
                      </ion-item>
                    }
                    <okr-file-input [i18n]="fileI18n()" preset="document" [sources]="privateSources" [mimeTypes]="anyFile" [files]="pickedFiles()" (filesChange)="onFilePicked($event)" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="fileErrors()" />
                  </ion-col>
                </ion-row>
              }
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="tagsI18n()" [value]="tagsText()" (valueChange)="onTagsChange($event)"
                    [maxLength]="fieldLength" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)"
          [maxLength]="notesLength" [errors]="notesErrors()" [readOnly]="isReadOnly()" />
      </form>
    }
  `,
})
export class VaultItemForm {
  /** private files: only the device's file dialog, never storage, gallery or camera (spec 1.238 §4.2) */
  protected readonly privateSources: readonly FileSource[] = ['upload'];
  /** any file is accepted, as before */
  protected readonly anyFile: readonly string[] = ['*/*'];

  // inputs
  public readonly i18n = input.required<VaultI18n>();
  public formData = model.required<VaultItemFormModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly itemForm = form(this.formData, (path) => validateVestTree(path, vaultItemValidations as any));
  private readonly validationResult = vestErrors(this.itemForm);

  constructor() {
    effect(() => this.valid.emit(this.itemForm().valid()));
    // a reset (cancel) rebuilds the form from formData: drop the typed draft with it
    effect(() => {
      if (!this.showForm()) this.tagsDraft.set(undefined);
    });
  }

  /** kept in step with the caps the Vest suite enforces */
  protected readonly titleLength = VAULT_TITLE_LENGTH;
  protected readonly fieldLength = VAULT_FIELD_LENGTH;
  protected readonly notesLength = DESCRIPTION_LENGTH;
  protected readonly customLabelLength = VAULT_CUSTOM_LABEL_LENGTH;
  protected readonly maxCustomFields = VAULT_MAX_CUSTOM_FIELDS;

  protected readonly warningColor = ColorIonic.Warning;
  protected readonly cardWarningMessages = [PFX + 'validation.cardNumber'];
  protected readonly showGenerator = signal(false);

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly title = computed(() => this.formData()?.title ?? '');
  protected readonly favorite = computed(() => this.formData()?.favorite ?? false);
  protected readonly notes = computed(() => this.formData()?.notes ?? '');
  /** what the member typed into «Kategorien» (kept as typed, so a trailing comma survives) */
  private readonly tagsDraft = signal<string | undefined>(undefined);
  protected readonly tagsText = computed(() => this.tagsDraft() ?? (this.formData()?.tags ?? []).join(', '));
  protected readonly isDocument = computed(() => this.formData()?.type === 'document');
  protected readonly pickedFiles = computed(() => (this.formData()?.upload ? [this.formData().upload as File] : []));
  protected readonly currentFileName = computed(() => (this.formData()?.upload ? '' : (this.formData()?.file?.name ?? '')));
  protected readonly cardWarning = computed(() => this.formData()?.type === 'creditCard' && cardNumberLooksWrong(this.formData()?.fields?.['number']));

  protected readonly fieldViews = computed<FieldView[]>(() => {
    const d = this.formData();
    const labels = this.i18n() as unknown as Record<string, Signal<string> | undefined>;
    return (ITEM_FIELDS[d?.type] ?? []).map((f) => ({
      key: f.key,
      concealed: f.concealed,
      long: LONG_FIELDS.has(f.key),
      value: d.fields?.[f.key] ?? '',
      label: labels[`field_${f.key}`]?.() ?? f.key,
    }));
  });

  protected readonly customFields = computed(() => this.formData()?.custom ?? []);
  protected readonly customErrors = computed(() => this.validationResult().getErrors('custom'));
  protected errorsOfCustom(i: number, part: 'label' | 'value'): string[] {
    return this.validationResult().getErrors(`custom.${i}.${part}`);
  }
  protected readonly customLabelI18n = computed(() => ({ name: 'customLabel', label: this.i18n().item_customLabel(), placeholder: '' }) as TextInputI18n);
  protected readonly customValueI18n = computed(() => ({ name: 'customValue', label: this.i18n().item_customValue(), placeholder: '', helper: '' }) as TextInputI18n);

  protected readonly titleErrors = computed(() => this.validationResult().getErrors('title'));
  protected readonly notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected readonly fileErrors = computed(() => this.validationResult().getErrors('file'));
  protected errorsOf(key: string): string[] {
    return this.validationResult().getErrors(`fields.${key}`);
  }

  protected readonly titleI18n = computed(() => ({ name: 'title', label: this.i18n().form_title(), placeholder: this.i18n().form_titlePlaceholder() }) as TextInputI18n);
  protected readonly favoriteI18n = computed(() => ({ name: 'favorite', label: this.i18n().form_favorite(), helper: '' }) as CheckboxI18n);
  protected readonly tagsI18n = computed(() => ({ name: 'tags', label: this.i18n().form_tags(), placeholder: this.i18n().form_tagsPlaceholder() }) as TextInputI18n);
  protected readonly notesI18n = computed(() => ({ name: 'notes', label: this.i18n().form_notes(), placeholder: '' }) as TextareaInputI18n);
  protected readonly fileI18n = computed(() => ({ name: 'file', label: this.i18n().form_filePick(), helper: this.i18n().form_fileHelper() }) as FileInputI18n);
  protected textI18n(f: FieldView): TextInputI18n {
    return { name: f.key, label: f.label, placeholder: '' } as TextInputI18n;
  }
  protected textareaI18n(f: FieldView): TextareaInputI18n {
    return { name: f.key, label: f.label, placeholder: '' };
  }
  protected passwordI18n(f: FieldView): PasswordInputI18n {
    return { name: f.key, label: f.label, placeholder: '' };
  }

  protected onFieldChange(fieldName: 'title' | 'favorite' | 'notes', fieldValue: string | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  /** one of the type's own fields (ITEM_FIELDS) */
  protected onValueChange(key: string, value: string): void {
    if ((this.formData()?.fields?.[key] ?? '') === value) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, fields: { ...vm.fields, [key]: value } }));
  }

  protected addCustom(): void {
    if (this.customFields().length >= VAULT_MAX_CUSTOM_FIELDS) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, custom: [...(vm.custom ?? []), { label: '', value: '', concealed: false }] }));
  }

  protected onCustomChange(i: number, part: 'label' | 'value' | 'concealed', value: string | boolean): void {
    if (this.customFields()[i]?.[part] === value) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, custom: (vm.custom ?? []).map((c, j) => (j === i ? { ...c, [part]: value } : c)) }));
  }

  protected removeCustom(i: number): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, custom: (vm.custom ?? []).filter((_, j) => j !== i) }));
  }

  protected onTagsChange(text: string): void {
    const tags = [...new Set(text.split(',').map((t) => t.trim()).filter(Boolean))];
    this.tagsDraft.set(text);
    if (tags.join(',') === (this.formData()?.tags ?? []).join(',')) return;
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, tags }));
  }

  protected onFilePicked(files: File[]): void {
    const upload = files[0];
    this.dirty.emit(true);
    this.formData.update((vm) => {
      // the title defaults to the file name
      const title = vm.title || (upload?.name ?? '');
      return { ...vm, title, upload };
    });
  }

  protected useGenerated(password: string): void {
    this.onValueChange('password', password);
    this.showGenerator.set(false);
  }
}
