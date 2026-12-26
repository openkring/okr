import { Component, computed, effect, input, linkedSignal, model, output, untracked } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonNote, IonRow } from '@ionic/angular';

import { LONG_NAME_LENGTH, NAME_LENGTH } from '@okr/shared-constants';
import { BaseType, CategoryDisplay, CategoryListModel, Field, FormMapping, OTHER_OPTION_VALUE, PropertyType, VisibilityRule } from '@okr/shared-models';
import {
  Checkbox, CheckboxI18n, ErrorNote, TextareaInput, TextareaInputI18n,
  StringSelect, StringSelectI18n, TextInput, TextInputI18n,
} from '@okr/shared-ui';
import { coerceBoolean, fill, isPrefillable, isSsnField, propertyTypeOf } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';

import {
  canAllowOther, defaultFromText, errorsUnder, failedSettings, fieldConfigValidations, fieldLabelLength, FormI18n, isDisplayField, isModelSelectField,
  isSettingShown, isTypedChoiceKey, propertyTypeLabel,
  templateFieldFor, typedListRequired,
} from '@okr/forms-util';

import { VisibilityRuleInput } from './visibility-rule.input';

const FIELD_WIDTHS: Field['width'][] = ['full', 'half', 'third'];
/** «Art des Werts» of an unsichtbares Feld, in the order the select offers them */
const VALUE_TYPES: PropertyType[] = ['boolean', 'number', 'text'];
/** how a category field shows its list, in the order the select offers them */
const DISPLAYS: CategoryDisplay[] = ['select', 'radio', 'checkboxes'];
/** the list of category lists (menu «Kategorien»); the builder is a modal, so the link opens a new tab and keeps unsaved work */
const CATEGORIES_URL = '/category/all/c-category';

/**
 * Configures one form-builder field: label/text, key, width, required, category, paragraph style, help and placeholder,
 * «Andere … erlauben» (choice fields), «Gesperrt, wenn per Link vorausgefüllt» (pre-fillable fields), the value type,
 * default and «darf per Link gesetzt werden» of an unsichtbares Feld, «Als eigene Angabe speichern» (on mappings with
 * properties) and the «Nur anzeigen, wenn …» rule. With `simple` only the
 * basic settings show. An AHV field (R1) is never pre-fillable and never a property.
 */
@Component({
  selector: 'okr-field-config-form',
  standalone: true,
  imports: [
    ErrorNote, TextInput, TextareaInput, StringSelect, Checkbox, VisibilityRuleInput,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonItem, IonNote,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    ion-item.hint { --min-height: 0; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              @if (isTextElement()) {
                <ion-row>
                  <ion-col size="12">
                    <okr-textarea-input variant="card" [i18n]="textI18n()" [value]="label()" (valueChange)="onFieldChange('label', $event)"
                      [maxLength]="labelLength()" [readOnly]="isReadOnly()" [errors]="labelErrors()" />
                  </ion-col>
                </ion-row>
              }
              @if (formData().type === 'paragraph') {
                <ion-row>
                  @if (isShown('isIndented')) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="isIndentedI18n()" [checked]="isIndented()" (checkedChange)="onFieldChange('isIndented', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                  @if (isShown('isSmall')) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="isSmallI18n()" [checked]="isSmall()" (checkedChange)="onFieldChange('isSmall', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (!isDisplay()) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="labelI18n()" [value]="label()" (valueChange)="onFieldChange('label', $event)"
                      [autofocus]="true" [maxLength]="labelLength()" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="labelErrors()" />
                  </ion-col>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="keyI18n()" [value]="key()" (valueChange)="onFieldChange('key', $event)"
                      [maxLength]="nameLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="keyErrors()" />
                  </ion-col>
                </ion-row>
              }
              @if (isImplicit()) {
                <!-- unsichtbares Feld (spec §8.1): never shown to the filler; its value comes from the page, the link or this default -->
                <ion-row>
                  @if (isShown('valueType')) {
                    <ion-col size="12" size-md="6">
                      <okr-string-select [i18n]="valueTypeI18n()" [stringList]="valueTypes" [labels]="valueTypeLabels()"
                        [selectedString]="valueType()" (selectedStringChange)="onValueTypeChange($event)"
                        [showHelper]="false" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="valueTypeErrors()" />
                    </ion-col>
                  }
                  @if (isShown('defaultValue')) {
                    <ion-col size="12" size-md="6">
                      @if (valueType() === 'boolean') {
                        <okr-checkbox [i18n]="defaultBooleanI18n()" [checked]="defaultValue() === true" (checkedChange)="onDefaultChange($event)"
                          [toggle]="true" justify="space-between" labelPlacement="start" [readOnly]="isReadOnly()" />
                      } @else {
                        <!-- the cap is the one the suite enforces on a text default (LONG_NAME_LENGTH) -->
                        <okr-text-input [i18n]="defaultValueI18n()" [value]="defaultText()" (valueChange)="onDefaultChange($event)"
                          [inputMode]="valueType() === 'number' ? 'decimal' : 'text'" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                      }
                      <okr-error-note [errors]="defaultValueErrors()" />
                    </ion-col>
                  }
                </ion-row>
                <ion-row>
                  @if (isShown('fromLink')) {
                    <ion-col size="12">
                      <okr-checkbox [i18n]="fromLinkI18n()" [checked]="fromLink()" (checkedChange)="onFieldChange('fromLink', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [showHelper]="true" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (isCourse()) {
                <!-- the course choice (1.152): which derived value holds the applicant type, i.e. who sees which courses -->
                <ion-row>
                  @if (isShown('audienceFrom')) {
                    <ion-col size="12" size-md="6">
                      <okr-string-select [i18n]="audienceFromI18n()" [stringList]="derivedKeys()"
                        [selectedString]="audienceFrom()" (selectedStringChange)="onFieldChange('audienceFrom', $event)"
                        [showHelper]="true" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="audienceFromErrors()" />
                      @if (derivedKeys().length === 0) {
                        <ion-item lines="none" class="hint"><ion-note>{{ i18n().field_audience_from_none() }}</ion-note></ion-item>
                      }
                    </ion-col>
                  }
                </ion-row>
              }
              @if (isModelSelect()) {
                <!-- a person/org/resource picker: the kind its list is limited to, and «Freie Eingabe erlauben» -->
                <ion-row>
                  @if (formData().type !== 'person' && isShown('filter')) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="filterI18n()" [value]="filter()" (valueChange)="onFieldChange('filter', $event)"
                        [maxLength]="nameLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="filterErrors()" />
                    </ion-col>
                  }
                  @if (isShown('allowCustom')) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="allowCustomI18n()" [checked]="allowCustom()" (checkedChange)="onFieldChange('allowCustom', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [showHelper]="true" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (formData().type === 'text') {
                <ion-row>
                  @if (isShown('autoGrow')) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="autoGrowI18n()" [checked]="autoGrow()" (checkedChange)="onFieldChange('autoGrow', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [showHelper]="true" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (formData().type === 'category') {
                <ion-row>
                  <ion-col size="12">
                    <okr-string-select [i18n]="categoryI18n()" [stringList]="categoryNames()"
                      [selectedString]="categoryName()" (selectedStringChange)="onFieldChange('categoryName', $event)"
                      [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="categoryNameErrors()" [params]="typedListParams()" />
                    <ion-item lines="none" class="hint">
                      <ion-note>{{ i18n().field_category_missing() }}
                        <a [href]="categoriesUrl" target="_blank" rel="noopener">{{ i18n().field_category_missing_link() }}</a>
                      </ion-note>
                    </ion-item>
                  </ion-col>
                </ion-row>
                <ion-row>
                  @if (isShown('display')) {
                    <ion-col size="12" size-md="6">
                      <okr-string-select [i18n]="displayI18n()" [stringList]="displays" [labels]="displayLabels()"
                        [selectedString]="display()" (selectedStringChange)="onFieldChange('display', $event)"
                        [showHelper]="false" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                  @if (offersPrice() && isShown('showPrice')) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="showPriceI18n()" [checked]="showPrice()" (checkedChange)="onFieldChange('showPrice', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [showHelper]="true" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (!isImplicit()) {
                <!-- an unsichtbares Feld has no width, is never required, and shows no help or placeholder -->
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-string-select [i18n]="widthI18n()" [stringList]="widths" [labels]="widthLabels()"
                      [selectedString]="width()" (selectedStringChange)="onFieldChange('width', $event)"
                      [readOnly]="isReadOnly()" />
                  </ion-col>
                  @if (!isDisplay()) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="requiredI18n()" [checked]="required()" (checkedChange)="onFieldChange('required', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (!isDisplay() && !isImplicit()) {
                <ion-row>
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="helpI18n()" [value]="helpText()" (valueChange)="onFieldChange('helpText', $event)"
                      [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="helpTextErrors()" />
                  </ion-col>
                  @if (isShown('placeholder')) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="placeholderI18n()" [value]="placeholder()" (valueChange)="onFieldChange('placeholder', $event)"
                        [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="placeholderErrors()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (showsOther() || showsLock()) {
                <ion-row>
                  @if (showsOther()) {
                    <ion-col size="12" size-md="6">
                      <!-- blocked on a typed choice key (gender): «other» is not one of its values; switching off stays possible -->
                      <okr-checkbox [i18n]="allowOtherI18n()" [checked]="allowOther()" (checkedChange)="onFieldChange('allowOther', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [readOnly]="isReadOnly() || (!canOther() && !allowOther())" />
                      <okr-error-note [errors]="allowOtherErrors()" />
                      @if (!canOther()) {
                        <ion-item lines="none" class="hint"><ion-note>{{ blockedOtherText() }}</ion-note></ion-item>
                      }
                    </ion-col>
                  }
                  @if (showsLock()) {
                    <ion-col size="12" size-md="6">
                      <okr-checkbox [i18n]="lockI18n()" [checked]="lockWhenPrefilled()" (checkedChange)="onFieldChange('lockWhenPrefilled', $event)"
                        [toggle]="true" justify="space-between" labelPlacement="start" [readOnly]="isReadOnly()" />
                    </ion-col>
                  }
                </ion-row>
              }
              @if (propertyType() && isShown('asProperty')) {
                <ion-row>
                  <ion-col size="12">
                    <okr-checkbox [i18n]="asPropertyI18n()" [checked]="asProperty()" (checkedChange)="onFieldChange('asProperty', $event)"
                      [toggle]="true" justify="space-between" labelPlacement="start" [showHelper]="true" [readOnly]="isReadOnly()" />
                  </ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>

        <!-- «Nur anzeigen, wenn …» — collapsed until switched on; an unsichtbares Feld is never shown anyway -->
        @if (!isImplicit()) {
          <ion-card>
            <ion-card-content class="ion-no-padding">
              <okr-visibility-rule-input [rule]="visibleIf()" (ruleChange)="onRuleChange($event)"
                [candidates]="candidates()" [categories]="categories()" [i18n]="i18n()"
                [isBlock]="formData().type === 'divider'" [errors]="ruleErrors()" [readOnly]="isReadOnly()" />
            </ion-card-content>
          </ion-card>
        }
      </form>
    }
  `,
})
export class FieldConfigForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly widths = FIELD_WIDTHS;
  protected readonly valueTypes = VALUE_TYPES;
  protected readonly displays = DISPLAYS;
  protected readonly categoriesUrl = CATEGORIES_URL;

  // inputs
  public readonly i18n = input.required<FormI18n>();
  public formData = model.required<Field>();
  /** names of the selectable category lists (`categories` collection), for a 'category' field */
  public readonly categoryNames = input<string[]>([]);
  /** the category lists, for the values of a condition on a category field */
  public readonly categories = input<CategoryListModel[]>([]);
  /** the fields a «Nur anzeigen, wenn …» condition may reference (the earlier input fields) */
  public readonly candidates = input<Field[]>([]);
  /** the form's collection mapping; only one with a `propertiesField` offers «Als eigene Angabe speichern» */
  public readonly mapping = input<FormMapping | undefined>();
  /** keys of the form's derived values: what a `course` field may take its audience from */
  public readonly derivedKeys = input<string[]>([]);
  /** names the field may not use as its key */
  public readonly reservedKeys = input<readonly string[]>([]);
  /** shows only the basic settings; a hidden one keeps its value, and one with an error is shown (`isShown`) */
  public readonly simple = input(false);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // signal form — wraps formData with Vest validation. The suite needs the form's mapping key («Andere …» is
  // refused on a typed choice key such as `gender`), which validateVestTree does not pass: a closure adds it.
  private readonly suiteWithContext = (model: Field) =>
    fieldConfigValidations(model, this.mapping()?.mappingKey, this.categories(), this.reservedKeys());
  protected readonly fieldConfigForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any),
  );

  // per-field Vest errors for the notes under each field
  private readonly validationResult = vestErrors(this.fieldConfigForm);
  protected labelErrors = computed(() => this.validationResult().getErrors('label'));
  protected keyErrors = computed(() => this.validationResult().getErrors('key'));
  protected categoryNameErrors = computed(() => this.validationResult().getErrors('categoryName'));
  protected filterErrors = computed(() => this.validationResult().getErrors('filter'));
  protected helpTextErrors = computed(() => this.validationResult().getErrors('helpText'));
  protected placeholderErrors = computed(() => this.validationResult().getErrors('placeholder'));
  protected allowOtherErrors = computed(() => this.validationResult().getErrors('allowOther'));
  protected audienceFromErrors = computed(() => this.validationResult().getErrors('audienceFrom'));
  protected valueTypeErrors = computed(() => this.validationResult().getErrors('valueType'));
  protected defaultValueErrors = computed(() => this.validationResult().getErrors('defaultValue'));
  /** the rule's errors, keyed relative to it — the rule editor shows them under each of its controls */
  protected ruleErrors = computed(() => errorsUnder(this.validationResult().getErrors(), 'visibleIf.'));

  /** the settings that have or had an error, so that a hidden one never blocks saving unseen */
  private readonly failed = linkedSignal<Record<string, string[]>, ReadonlySet<string>>({
    source: () => this.validationResult().getErrors(),
    computation: (errors, previous) => failedSettings(errors, previous?.value ?? new Set()),
  });

  constructor() {
    effect(() => this.valid.emit(this.fieldConfigForm().valid()));
  }

  /** whether a setting is shown: all of them, or in the simple editor the basic ones and those with an error */
  protected isShown(setting: string): boolean {
    return isSettingShown(setting, this.simple(), this.failed());
  }

  // computed field accessors
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly isDisplay = computed(() => isDisplayField(this.formData().type));
  /** display elements whose static text is entered as prose */
  protected readonly isTextElement = computed(() => this.formData().type === 'label' || this.formData().type === 'paragraph');
  // a paragraph is indented and small unless switched off
  protected readonly isIndented = computed(() => {
    const fd = this.formData();
    return fd.type === 'paragraph' ? fd.isIndented !== false : false;
  });
  protected readonly isSmall = computed(() => {
    const fd = this.formData();
    return fd.type === 'paragraph' ? fd.isSmall !== false : false;
  });
  protected readonly labelLength = computed(() => fieldLabelLength(this.formData()));
  protected readonly label = computed(() => this.formData().label ?? '');
  protected readonly key = computed(() => this.formData().key ?? '');
  protected readonly width = computed(() => this.formData().width ?? 'full');
  protected readonly required = computed(() => this.formData().required === true);
  protected readonly helpText = computed(() => this.formData().helpText ?? '');
  protected readonly placeholder = computed(() => this.formData().placeholder ?? '');
  protected readonly visibleIf = computed(() => this.formData().visibleIf);
  protected readonly asProperty = computed(() => this.formData().asProperty === true);
  /** the property type the answer would be stored as; undefined hides the switch (no properties on this mapping, a type that cannot be one, or an AHV field — R1) */
  protected readonly propertyType = computed(() => {
    const fd = this.formData();
    return this.mapping()?.propertiesField && !isSsnField(fd) && fd.type !== 'course' ? propertyTypeOf(fd) : undefined;
  });
  protected readonly isImplicit = computed(() => this.formData().type === 'implicit');
  protected readonly isCourse = computed(() => this.formData().type === 'course');
  // person / org / resource picker
  protected readonly isModelSelect = computed(() => isModelSelectField(this.formData()));
  protected readonly filter = computed(() => {
    const fd = this.formData();
    return isModelSelectField(fd) ? fd.filter ?? '' : '';
  });
  protected readonly allowCustom = computed(() => {
    const fd = this.formData();
    return isModelSelectField(fd) && fd.allowCustom === true;
  });
  /** a text field grows with its content unless switched off */
  protected readonly autoGrow = computed(() => {
    const fd = this.formData();
    return fd.type === 'text' && fd.autoGrow !== false;
  });
  protected readonly audienceFrom = computed(() => {
    const fd = this.formData();
    return fd.type === 'course' ? fd.audienceFrom ?? '' : '';
  });
  /**
   * «Andere … erlauben» belongs to a category field (a closed list of choices). A switch that is
   * already on (pasted JSON) is shown anyway, so its error is visible and it can be switched off.
   */
  protected readonly offersOther = computed(() => this.allowOther() || (!isSsnField(this.formData()) && this.formData().type === 'category'));
  protected readonly showsOther = computed(() => this.offersOther() && this.isShown('allowOther'));
  protected readonly canOther = computed(() => canAllowOther(this.formData(), this.mapping()?.mappingKey, this.selectedList()));
  /** the hint under a blocked «Andere …»: the list's own item `other` (a list problem) or a typed key (a model problem) */
  protected readonly blockedOtherText = computed(() => {
    const fd = this.formData();
    const listHasOther = (this.selectedList()?.items ?? []).some(item => item.name === OTHER_OPTION_VALUE);
    const listIsTheReason = fd.type === 'category' && listHasOther && !isSsnField(fd) && !isTypedChoiceKey(this.mapping()?.mappingKey, fd.key);
    return listIsTheReason ? this.i18n().field_allow_other_list_blocked() : this.i18n().field_allow_other_blocked();
  });
  protected readonly allowOther = computed(() => (this.formData() as { allowOther?: boolean }).allowOther === true);
  /** a field a link can fill (never an AHV field, R1); an unsichtbares Feld is never shown, so it has nothing to lock */
  protected readonly offersLock = computed(() => !this.isImplicit() && !this.isCourse() && isPrefillable(this.formData()));
  protected readonly showsLock = computed(() => this.offersLock() && this.isShown('lockWhenPrefilled'));
  protected readonly lockWhenPrefilled = computed(() => this.formData().lockWhenPrefilled === true);
  // unsichtbares Feld
  protected readonly valueType = computed(() => {
    const fd = this.formData();
    return fd.type === 'implicit' ? fd.valueType ?? '' : '';
  });
  protected readonly defaultValue = computed(() => {
    const fd = this.formData();
    return fd.type === 'implicit' ? fd.defaultValue : undefined;
  });
  /**
   * The key that re-seeds the default input: field id + value type. A memoized `computed`, not an inline source —
   * linkedSignal has no source-equality check, so an inline function reading `formData()` would re-run the
   * computation on every write; the computed only notifies when the key string really changes.
   */
  private readonly defaultTextKey = computed(() => `${this.formData().id}|${this.valueType()}`);
  /**
   * The text in the default input, as the author typed it. Re-seeded from the stored default (read untracked) only
   * when the key changes, so a write to `formData` never rewrites the text under the cursor («0.» stays «0.»).
   */
  protected readonly defaultText = linkedSignal<string, string>({
    source: this.defaultTextKey,
    computation: () => untracked(() => {
      const value = this.defaultValue();
      return value === undefined || value === null ? '' : String(value);
    }),
  });
  protected readonly fromLink = computed(() => {
    const fd = this.formData();
    return fd.type === 'implicit' && fd.fromLink === true;
  });
  protected readonly valueTypeLabels = computed(() => VALUE_TYPES.map(t => propertyTypeLabel(this.i18n(), t)));
  protected readonly categoryName = computed(() => {
    const fd = this.formData();
    return fd.type === 'category' ? fd.categoryName ?? '' : '';
  });
  /** the chosen category list, once the lists are loaded */
  private readonly selectedList = computed(() => {
    const fd = this.formData();
    return fd.type === 'category' ? this.categories().find(c => c.name === fd.categoryName) : undefined;
  });
  protected readonly display = computed<CategoryDisplay>(() => {
    const fd = this.formData();
    return fd.type === 'category' ? fd.display ?? 'select' : 'select';
  });
  protected readonly showPrice = computed(() => {
    const fd = this.formData();
    return fd.type === 'category' && fd.showPrice === true;
  });
  /** «Preis anzeigen» belongs to a list with a priced item; a switch that is already on stays visible so it can be switched off */
  protected readonly offersPrice = computed(() =>
    this.showPrice() || (this.selectedList()?.items ?? []).some(item => (item.price ?? 0) > 0));
  /** the list a typed choice key requires: fills «{name}» of the mismatch error */
  protected readonly typedListParams = computed(() => {
    const fd = this.formData();
    const name = fd.type === 'category' ? typedListRequired(fd, templateFieldFor(this.mapping()?.mappingKey, fd.key)) : undefined;
    return { name: name ?? '' };
  });
  protected readonly displayLabels = computed(() => [
    this.i18n().field_display_select(), this.i18n().field_display_radio(), this.i18n().field_display_checkboxes(),
  ]);
  protected readonly displayI18n = computed<StringSelectI18n>(() => ({
    name: 'display', label: this.i18n().field_display(),
  }));
  protected readonly showPriceI18n = computed<CheckboxI18n>(() => ({
    name: 'showPrice', label: this.i18n().field_show_price(), helper: this.i18n().field_show_price_helper(),
  }));

  protected readonly textI18n = computed<TextareaInputI18n>(() => ({
    name: 'label', label: this.i18n().field_text(), placeholder: '',
  }));
  protected readonly labelI18n = computed<TextInputI18n>(() => ({
    name: 'label', label: this.i18n().field_label(), placeholder: '', helper: '',
  }));
  protected readonly keyI18n = computed<TextInputI18n>(() => ({
    name: 'key', label: this.i18n().field_key(), placeholder: 'firstName', helper: this.i18n().field_key_helper(),
  }));
  protected readonly categoryI18n = computed<StringSelectI18n>(() => ({
    name: 'categoryName', label: this.i18n().field_category(), helper: this.i18n().field_category_helper(),
  }));
  protected readonly filterI18n = computed<TextInputI18n>(() => ({
    name: 'filter', label: this.i18n().field_filter(), placeholder: '', helper: this.i18n().field_filter_helper(),
  }));
  protected readonly allowCustomI18n = computed<CheckboxI18n>(() => ({
    name: 'allowCustom', label: this.i18n().field_allow_custom(), helper: this.i18n().field_allow_custom_helper(),
  }));
  protected readonly autoGrowI18n = computed<CheckboxI18n>(() => ({
    name: 'autoGrow', label: this.i18n().field_auto_grow(), helper: this.i18n().field_auto_grow_helper(),
  }));
  protected readonly audienceFromI18n = computed<StringSelectI18n>(() => ({
    name: 'audienceFrom', label: this.i18n().field_audience_from(), helper: this.i18n().field_audience_from_helper(),
  }));
  protected readonly widthI18n = computed<StringSelectI18n>(() => ({
    name: 'width', label: this.i18n().width(),
  }));
  protected readonly widthLabels = computed(() => [
    this.i18n().field_width_full(), this.i18n().field_width_half(), this.i18n().field_width_third(),
  ]);
  protected readonly isIndentedI18n = computed<CheckboxI18n>(() => ({
    name: 'isIndented', label: this.i18n().field_is_indented(), helper: '',
  }));
  protected readonly isSmallI18n = computed<CheckboxI18n>(() => ({
    name: 'isSmall', label: this.i18n().field_is_small(), helper: '',
  }));
  protected readonly requiredI18n = computed<CheckboxI18n>(() => ({
    name: 'required', label: this.i18n().required(), helper: '',
  }));
  protected readonly helpI18n = computed<TextInputI18n>(() => ({
    name: 'helpText', label: this.i18n().help(), placeholder: '', helper: '',
  }));
  protected readonly placeholderI18n = computed<TextInputI18n>(() => ({
    name: 'placeholder', label: this.i18n().field_placeholder(), placeholder: '', helper: '',
  }));

  protected readonly allowOtherI18n = computed<CheckboxI18n>(() => ({
    name: 'allowOther', label: this.i18n().field_allow_other(), helper: '',
  }));
  protected readonly lockI18n = computed<CheckboxI18n>(() => ({
    name: 'lockWhenPrefilled', label: this.i18n().field_lock_prefilled(), helper: '',
  }));
  protected readonly valueTypeI18n = computed<StringSelectI18n>(() => ({
    name: 'valueType', label: this.i18n().field_value_type(),
  }));
  protected readonly defaultValueI18n = computed<TextInputI18n>(() => ({
    name: 'defaultValue', label: this.i18n().field_default_value(), placeholder: '', helper: '',
  }));
  protected readonly defaultBooleanI18n = computed<CheckboxI18n>(() => ({
    name: 'defaultValue', label: this.i18n().field_default_value(), helper: '',
  }));
  protected readonly fromLinkI18n = computed<CheckboxI18n>(() => ({
    name: 'fromLink', label: this.i18n().field_from_link(), helper: this.i18n().field_from_link_helper(),
  }));

  protected readonly asPropertyI18n = computed<CheckboxI18n>(() => {
    const type = this.propertyType();
    return {
      name: 'asProperty', label: this.i18n().field_as_property(),
      helper: type ? fill(this.i18n().field_as_property_helper(), { type: propertyTypeLabel(this.i18n(), type) }) : '',
    };
  });

  /** A rule switched off removes the key — the stored field carries no empty `visibleIf`. */
  protected onRuleChange(rule: VisibilityRule | undefined): void {
    this.dirty.emit(true);
    this.formData.update((vm) => {
      const { visibleIf: _old, ...rest } = vm;
      return (rule ? { ...rest, visibleIf: rule } : rest) as Field;
    });
  }

  protected onFieldChange(fieldName: string, fieldValue: string | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }) as Field);
  }

  /** A new value type drops the default: one of the old type would no longer fit. */
  protected onValueTypeChange(valueType: string): void {
    const fd = this.formData();
    if (fd.type !== 'implicit' || fd.valueType === valueType || !VALUE_TYPES.includes(valueType as PropertyType)) return;
    const { defaultValue: _old, ...rest } = fd;
    this.dirty.emit(true);
    this.formData.set({ ...rest, valueType: valueType as PropertyType });
  }

  /**
   * The default of an unsichtbares Feld: a boolean from the switch, otherwise what `defaultFromText` makes of the
   * typed text (keep / remove / set). The input keeps showing what was typed in every case.
   */
  protected onDefaultChange(value: string | boolean): void {
    const fd = this.formData();
    if (fd.type !== 'implicit') return;
    let next: BaseType | undefined;
    if (typeof value === 'boolean') {
      next = value;
    } else {
      this.defaultText.set(value);
      const change = defaultFromText(fd.valueType, value, fd.defaultValue);
      if (change.action === 'keep') return;
      next = change.action === 'set' ? change.value : undefined;
    }
    if (next === fd.defaultValue) return;
    const { defaultValue: _old, ...rest } = fd;
    this.dirty.emit(true);
    this.formData.set(next === undefined ? rest : { ...rest, defaultValue: next });
  }
}
