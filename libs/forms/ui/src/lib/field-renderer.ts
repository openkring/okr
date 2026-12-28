import { Component, computed, inject, input, signal } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { combineLatest, of, switchMap } from 'rxjs';
import { FieldTree } from '@angular/forms/signals';
import { IonItem, IonLabel, IonList } from '@ionic/angular';
import { CountrySelect, CountrySelectI18n, Checkbox, CheckboxGroup, CheckboxGroupI18n, CheckboxI18n, FileInput, FileInputI18n, RadioGroup, RadioGroupI18n, DateInput, DateInputI18n, EmailInput, EmailInputI18n, ErrorNote, IbanInput, IbanInputI18n, TextareaInput, TextareaInputI18n, NumberInput, NumberInputI18n, PasswordInput, PasswordInputI18n, PhoneInput, PhoneInputI18n, StringSelect, StringSelectI18n, TextInput, TextInputI18n, TimeInput, TimeInputI18n } from '@okr/shared-ui';
import { ChSsnMask } from '@okr/shared-config';
import { COMMENT_LENGTH, SSN_LENGTH } from '@okr/shared-constants';
import { I18nService } from '@okr/shared-i18n';
import { categoryChoices, choicePriceSuffix, isKnownFieldType } from '@okr/forms-util';
import { CategoryListModel, Field, OTHER_OPTION_VALUE } from '@okr/shared-models';
import { AhvFormat, FORM_OTHER_TEXT_MAX, type FileSource, ModelSelectChoice, PublicCourseOption, choiceByName, fill, formatAhv, formatCourseRange, getItemLabel, isModelSelect, matchModelChoices } from '@okr/shared-util-core';

/** Validator error → shared validation text (`@shared/util-core.validation.*`, resolved by okr-error-note). */
const ERROR_KEYS: [string, string][] = [
  ['required', 'required'],
  ['email', 'validEmailFormat'],
  ['minlength', 'tooShort'],
  ['maxlength', 'tooLong'],
  ['phone', 'addressInvalidPhoneFormat'],
  ['iban', 'validIban'],
  ['ibanCountry', 'validIban'],
  ['ssn', 'validSSN'],
  ['min', 'minWrong'],
  ['max', 'maxWrong'],
  ['minDate', 'minWrong'],
  ['maxDate', 'maxWrong'],
];

/** The labels of the «Andere …» choice and its text (spec §9) — resolved by the host from `FORM_I18N_KEYS`. */
export interface FieldOtherI18n {
  /** the last option, e.g. «Andere …» */
  option: string;
  /** shown by a category select while nothing is chosen, e.g. «Bitte wählen» */
  pleaseChoose?: string;
  /** the placeholder of its text input, e.g. «Deine Antwort» */
  placeholder: string;
}

/** The fallback for a host that passes no labels (the German texts of `field_other_option` / `field_other_placeholder`). */
export const DEFAULT_FIELD_OTHER_I18N: FieldOtherI18n = { option: 'Andere …', placeholder: 'Deine Antwort', pleaseChoose: 'Bitte wählen' };

/** The texts of the course choice (1.152) — resolved by the host from `FORM_I18N_KEYS`. */
export interface FieldCourseI18n {
  /** shown while the applicant type is unknown, e.g. «Sobald du dein Geburtsdatum angegeben hast …» */
  hint: string;
  /** «noch {count} Plätze» */
  places: string;
  /** «noch 1 Platz» */
  placesOne: string;
  /** «ausgebucht» */
  full: string;
}

/** The fallback for a host that passes no labels (the German texts). */
export const DEFAULT_FIELD_COURSE_I18N: FieldCourseI18n = {
  hint: 'Sobald du dein Geburtsdatum angegeben hast, siehst du hier die passenden Kurse.',
  places: 'noch {count} Plätze',
  placesOne: 'noch 1 Platz',
  full: 'ausgebucht',
};

/** The texts of a person / org / resource picker — resolved by the host from `FORM_I18N_KEYS`. */
export interface FieldPickI18n {
  /** «Nichts gefunden.» — the typed name matches no entry and free text is not allowed */
  none: string;
}

/** The fallback for a host that passes no labels (the German text). */
export const DEFAULT_FIELD_PICK_I18N: FieldPickI18n = { none: 'Nichts gefunden.' };

/** The usual Swiss example number, shown while an AHV field is empty. */
const SSN_PLACEHOLDER = '756.1234.5678.97';

/**
 * Renders one form-builder field. The width (full/half/third) is applied by the parent
 * FormRenderer on this host element, so consecutive narrow fields share a line.
 */
@Component({
  selector: 'okr-field-renderer',
  standalone: true,
  imports: [
    IonItem, IonLabel, IonList,
    TextInput, TextareaInput, EmailInput, PhoneInput, IbanInput, PasswordInput, NumberInput,
    DateInput, TimeInput, Checkbox, CheckboxGroup, RadioGroup, FileInput, StringSelect, CountrySelect, ErrorNote,
  ],
  styles: [`
    :host { display: block; }
    .help-text   { font-size: 12px; color: var(--ion-color-medium); padding: 2px 16px 4px; }
    .static-label { padding: 8px 16px; white-space: pre-wrap; }
    .paragraph { margin: 0; padding: 8px 16px; white-space: pre-wrap; }
    .paragraph.indented { padding-left: 32px; }
    .paragraph.small { font-size: 0.85em; color: var(--ion-color-medium-shade); }
    .field-divider { border: none; border-top: 1px solid var(--ion-color-step-200, #ccc); margin: 12px 16px; }
    .suggestions { margin: 0 16px 4px; padding: 0; border: 1px solid var(--ion-color-step-150, #ddd); border-radius: 6px; }
  `],
  template: `
    @if (isPicker()) {
      <!-- a person / org / resource: type a name, pick it from the matches below (or keep the typed name when allowed) -->
      <okr-text-input [i18n]="textI18n()" [value]="courseValue()" (valueChange)="onPickerText($event)"
        [maxLength]="otherTextMax" [readOnly]="readOnly()" />
      @if (suggestions().length > 0) {
        <ion-list class="suggestions" lines="none">
          @for (choice of suggestions(); track choice.key) {
            <ion-item [button]="true" [detail]="false" (click)="pickChoice(choice)">
              <ion-label>{{ choice.name }}</ion-label>
            </ion-item>
          }
        </ion-list>
      } @else if (noMatch()) {
        <div class="help-text">{{ pickI18n().none }}</div>
      }
    } @else {
    @switch (field().type) {
      @case ('text') {
        @if ($any(field()).multiline) {
          <!-- the card shows no label of its own, only its title -->
          <okr-textarea-input variant="card" [title]="cardTitle()" [i18n]="notesI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" />
        } @else if ($any(field()).autoGrow !== false) {
          <!-- auto-growing (default): starts as one line, grows with the text -->
          <okr-textarea-input [i18n]="textI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()"
            [rows]="1" [maxLength]="$any(field()).maxLength ?? autoGrowLength" />
        } @else {
          <okr-text-input [i18n]="textI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" />
        }
      }
      @case ('email') {
        <okr-email [i18n]="emailI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" [copyable]="false" />
      }
      @case ('iban') {
        <okr-iban [i18n]="ibanI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" [copyable]="false" />
      }
      @case ('ssn') {
        <okr-text-input [i18n]="ssnI18n()" [value]="ssnValue()" (valueChange)="setValue($event)"
          [maxLength]="ssnLength" [mask]="ssnMask" [readOnly]="readOnly()" />
      }
      @case ('phone') {
        <okr-phone [i18n]="phoneI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" [copyable]="false" />
      }
      @case ('password') {
        <okr-password-input [i18n]="passwordI18n()" [value]="strValue()" (valueChange)="setValue($event)" [copyable]="false" />
      }
      @case ('number') {
        <okr-number-input [i18n]="numberI18n()" [value]="$any(value())" (valueChange)="setValue($event)" [readOnly]="readOnly()"
          [min]="$any(field()).min" [max]="$any(field()).max" [integer]="$any(field()).integer ?? false" />
      }
      @case ('date') {
        <okr-date-input [i18n]="dateI18n()" [storeDate]="strValue()" (storeDateChange)="setValue($event)" [readOnly]="readOnly()" />
      }
      @case ('time') {
        <okr-time-input [i18n]="timeI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" locale="de-ch" />
      }
      @case ('category') {
        @if (category()) {
          @switch (categoryDisplay()) {
            @case ('radio') {
              <okr-radio-group [i18n]="groupI18n()" [stringList]="categoryValues()" [labels]="categoryLabels()"
                [selectedString]="strValue()" (selectedStringChange)="setValue($event)" [readOnly]="readOnly()" />
            }
            @case ('checkboxes') {
              <okr-checkbox-group [i18n]="groupI18n()" [stringList]="categoryValues()" [labels]="categoryLabels()"
                [selectedStrings]="arrValue()" (selectedStringsChange)="setValue($event)" [readOnly]="readOnly()" />
            }
            @default {
              <okr-string-select [i18n]="selectI18n()" [stringList]="categoryValues()" [labels]="categoryLabels()"
                [placeholder]="categoryPlaceholder()" [selectedString]="strValue()" (selectedStringChange)="setValue($event)"
                [readOnly]="readOnly()" />
            }
          }
        }
      }
      @case ('country') {
        <okr-country-select [i18n]="countryI18n()" [value]="strValue()" (valueChange)="setValue($event)" [readOnly]="readOnly()" />
      }

      @case ('checkbox') {
        <okr-checkbox [i18n]="checkboxI18n()" [checked]="boolValue()" (checkedChange)="setValue($event)" [readOnly]="readOnly()" />
      }
      @case ('file') {
        <okr-file-input [i18n]="fileI18n()" [accept]="$any(field()).accept ?? '*/*'" [multiple]="maxCount() > 1"
          (filesChange)="onFilesChange($event)" [readOnly]="readOnly()" />
      }
      @case ('images') {
        <okr-file-input [i18n]="fileI18n()" preset="image" [sources]="publicImageSources" [multiple]="maxCount() > 1" [max]="maxCount()"
          (filesChange)="onFilesChange($event)" [readOnly]="readOnly()" />
      }
      @case ('label') {
        <div class="static-label">{{ field().label }}</div>
      }
      @case ('paragraph') {
        <p class="paragraph" [class.indented]="$any(field()).isIndented !== false" [class.small]="$any(field()).isSmall !== false">{{ field().label }}</p>
      }
      @case ('divider') {
        <hr class="field-divider" />
      }
      @case ('course') {
        <!-- the course choice (1.152): one checkbox per course, ticking one unticks the others -->
        @if (!audienceKnown()) {
          <div class="static-label">{{ field().label }}</div>
          <div class="help-text">{{ courseI18n().hint }}</div>
        } @else if (courses().length > 0) {
          <div class="static-label">{{ field().label }}</div>
          @for (c of courses(); track c.key) {
            <okr-checkbox [i18n]="courseCheckboxI18n(c)" [checked]="courseValue() === c.key"
              (checkedChange)="pickCourse(c.key, $event)" [readOnly]="readOnly() || c.isFull" />
          }
        }
      }
      @case ('implicit') {
        <!-- never rendered: the value comes from the section or the link (1.125 B) -->
      }
      @default {
        <!-- a field of a retired type (archived definition) renders nothing -->
        @if (isKnownType()) {
          <ion-item lines="none">
            <ion-label color="medium">{{ field().label }} ({{ field().type }})</ion-label>
          </ion-item>
        }
      }
    }
    }
    <!-- «Andere …» picked: its own required text, stored under <key>Other (spec §9) -->
    @if (otherSelected()) {
      @if (otherAnswer(); as other) {
        <okr-text-input [i18n]="otherTextI18n()" [value]="otherValue()" (valueChange)="setOtherValue($event)"
          [maxLength]="otherTextMax" [readOnly]="readOnly()" />
        <okr-error-note [errors]="errorKeysOf(other)" />
      }
    }
    @if (field().type !== 'implicit') {
      @if (field().helpText) {
        <div class="help-text">{{ field().helpText }}</div>
      }
      <okr-error-note [errors]="errorKeys()" />
    }
  `,
})
export class FieldRenderer {
  public readonly field = input.required<Field>();
  /** the answer of this field in the parent's signal form */
  public readonly answer = input.required<FieldTree<unknown>>();
  /** the category list of a 'category' field (looked up by the parent from field.categoryName) */
  public readonly category = input<CategoryListModel | undefined>();
  /** shown but not changeable — a field a link pre-filled with `lockWhenPrefilled` (spec §8); its value still submits */
  public readonly readOnly = input(false);
  /** the `<key>Other` answer of a field with `allowOther`; absent otherwise */
  public readonly otherAnswer = input<FieldTree<unknown> | undefined>();
  public readonly otherI18n = input<FieldOtherI18n>(DEFAULT_FIELD_OTHER_I18N);
  /** the courses offered to the applicant (already filtered by type) — a 'course' field only */
  public readonly courses = input<PublicCourseOption[]>([]);
  /** the applicant type is known; until then a 'course' field shows its hint */
  public readonly audienceKnown = input(false);
  public readonly courseI18n = input<FieldCourseI18n>(DEFAULT_FIELD_COURSE_I18N);
  /** the list of a person / org / resource picker; empty = the name is typed */
  public readonly choices = input<ModelSelectChoice[]>([]);
  /** the `<key>Key` answer of a picker — holds the okey of the picked record; absent when a real field owns that key */
  public readonly keyAnswer = input<FieldTree<unknown> | undefined>();
  public readonly pickI18n = input<FieldPickI18n>(DEFAULT_FIELD_PICK_I18N);

  /** the answer's value; the parent may change it from outside an event (a course unticked, a hidden field reset) */
  protected readonly value = computed(() => this.answer()().value());
  /** the answer as text (the course key, a picker's name) */
  protected readonly courseValue = computed(() => {
    const value = this.value();
    return typeof value === 'string' ? value : '';
  });
  /** the okey picked while no `<key>Key` answer holds it (a real field owns that key) */
  private readonly localPickedKey = signal('');
  /** the okey of the record picked in a picker; '' while the name is typed — the parent resets it when the field is hidden */
  private readonly pickedKey = computed(() => {
    const keyAnswer = this.keyAnswer();
    if (!keyAnswer) return this.localPickedKey();
    const value = keyAnswer().value();
    return typeof value === 'string' ? value : '';
  });

  protected readonly isPicker = computed(() => isModelSelect(this.field()));
  /** the matches of the typed name, while nothing is picked */
  protected readonly suggestions = computed(() =>
    this.isPicker() && !this.readOnly() && this.pickedKey() === '' ? matchModelChoices(this.choices(), this.courseValue()) : []
  );
  /** a typed name that matches nothing, where only listed entries count */
  protected readonly noMatch = computed(() => {
    const f = this.field();
    return isModelSelect(f) && f.allowCustom !== true && this.choices().length > 0
      && this.pickedKey() === '' && this.courseValue().trim() !== '';
  });

  // required marker appended to the primitive's own label
  protected readonly fieldLabel = computed(() => this.field().label + (this.field().required ? ' *' : ''));

  /** no title, and no lone required mark, for a field without a label */
  protected readonly cardTitle = computed(() => (this.field().label?.trim() ? this.fieldLabel() : ''));

  protected readonly textI18n = computed<TextInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '', helper: '',
  }));
  protected readonly notesI18n = computed<TextareaInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly emailI18n = computed<EmailInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly ibanI18n = computed<IbanInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly ssnI18n = computed<TextInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder || SSN_PLACEHOLDER, helper: '',
  }));
  /** the AHV mask and the length cap the person form uses for the same number */
  protected readonly ssnMask = ChSsnMask;
  protected readonly ssnLength = SSN_LENGTH;
  /** cap of an auto-growing text field without its own maxLength */
  protected readonly autoGrowLength = COMMENT_LENGTH;
  protected readonly phoneI18n = computed<PhoneInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly passwordI18n = computed<PasswordInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly numberI18n = computed<NumberInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '', helper: '',
  }));
  protected readonly dateI18n = computed<DateInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly timeI18n = computed<TimeInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), placeholder: this.field().placeholder ?? '',
  }));
  protected readonly selectI18n = computed<StringSelectI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(),
  }));
  protected readonly checkboxI18n = computed<CheckboxI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(), helper: '',
  }));

  protected readonly groupI18n = computed<RadioGroupI18n & CheckboxGroupI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(),
  }));
  protected readonly countryI18n = computed<CountrySelectI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(),
  }));
  protected readonly fileI18n = computed<FileInputI18n>(() => ({
    name: this.field().key, label: this.fieldLabel(),
  }));

  private readonly i18nService = inject(I18nService);

  private readonly categoryField = computed(() => {
    const f = this.field();
    return f.type === 'category' ? f : undefined;
  });
  /** an absent `display` means a select */
  protected readonly categoryDisplay = computed(() => this.categoryField()?.display ?? 'select');
  /** «Andere …» is offered by a category field: `allowOther`, a list with items, and a text answer from the parent */
  private readonly categoryHasOther = computed(() =>
    this.categoryField()?.allowOther === true && (this.category()?.items.length ?? 0) > 0 && !this.category()?.items.some(i => i.name === OTHER_OPTION_VALUE) && !!this.otherAnswer()
  );
  private readonly categoryOptions = computed(() => {
    const f = this.categoryField();
    if (!f) return [];
    // without the synthetic «Andere …» entry the list's real items (even one named `other`) stay
    return categoryChoices(this.categoryHasOther() ? f : { ...f, allowOther: false }, this.category(), this.otherI18n().option);
  });
  protected readonly categoryValues = computed(() => this.categoryOptions().map(c => c.value));
  /** the translation keys of the list's items (`getItemLabel`), resolved to the active language */
  private readonly itemLabels = toSignal(
    toObservable(computed(() => (this.category()?.items ?? []).map(item => getItemLabel(this.category(), item.name)))).pipe(
      switchMap(keys => keys.length > 0 ? combineLatest(keys.map(key => this.i18nService.translate(key))) : of([] as string[]))
    ),
    { initialValue: [] as string[] }
  );
  /** translated item names, with the price behind them when the field shows prices; «Andere …» last */
  protected readonly categoryLabels = computed(() => {
    const f = this.categoryField();
    const items = this.category()?.items ?? [];
    const translated = this.itemLabels();
    return this.categoryOptions().map(choice => {
      const index = items.findIndex(item => item.name === choice.value);
      if (index < 0) return choice.label;
      const label = translated.length === items.length && translated[index] ? translated[index] : choice.label;
      return f?.showPrice === true ? label + choicePriceSuffix(items[index].price, items[index].currency) : label;
    });
  });
  protected readonly categoryPlaceholder = computed(() =>
    this.field().placeholder || this.otherI18n().pleaseChoose || DEFAULT_FIELD_OTHER_I18N.pleaseChoose || ''
  );

  protected readonly isKnownType = computed(() => isKnownFieldType(this.field().type));
  /** public forms are anonymous: never the app's storage */
  protected readonly publicImageSources: readonly FileSource[] = ['upload', 'gallery', 'camera', 'clipboard'];
  protected readonly maxCount = computed(() => {
    const f = this.field();
    return f.type === 'file' || f.type === 'images' ? f.maxCount ?? 1 : 1;
  });
  /** «Andere …» is offered: a category field with `allowOther`, and the parent gave it a text answer */
  private readonly hasOther = computed(() => this.field().type === 'category' && this.categoryHasOther());
  protected readonly otherTextI18n = computed<TextInputI18n>(() => ({
    name: this.field().key + 'Other', label: this.otherI18n().option + ' *', placeholder: this.otherI18n().placeholder, helper: '',
  }));
  /** the same cap the server enforces on an «Andere» text */
  protected readonly otherTextMax = FORM_OTHER_TEXT_MAX;

  // bridge: primitives emit (value/checked)Change → write back into the answer of the signal form
  protected strValue(): string { return (this.value() ?? '') as string; }
  /** a complete number shows as 756.1234.5678.97; a half-typed one is handed back unchanged (formatAhv) */
  protected ssnValue(): string { return formatAhv(this.strValue(), AhvFormat.Friendly); }
  protected boolValue(): boolean { return !!this.value(); }
  protected arrValue(): string[] { const value = this.value(); return Array.isArray(value) ? value as string[] : []; }
  protected setValue(value: string | string[] | boolean | number | File | File[] | null): void {
    const state = this.answer()();
    state.value.set(value);
    state.markAsDirty();
    state.markAsTouched();
  }

  /** «Name · 12.03.–30.04.2027», with «noch 3 Plätze» / «ausgebucht» when the course is limited */
  protected courseCheckboxI18n(course: PublicCourseOption): CheckboxI18n {
    const i18n = this.courseI18n();
    let places = '';
    if (course.isFull) places = i18n.full;
    else if (course.remaining === 1) places = i18n.placesOne;
    else if (course.remaining > 1) places = fill(i18n.places, { count: course.remaining });
    const range = formatCourseRange(course.startDate, course.endDate);
    const label = [course.name, range].filter(Boolean).join(' · ') + (places ? ' – ' + places : '');
    return { name: this.field().key + '-' + course.key, label, helper: '' };
  }

  /** typing changes the name; a name typed exactly like one entry picks it, anything else unpicks */
  protected onPickerText(text: string): void {
    const match = choiceByName(this.choices(), text);
    this.setPickedKey(match?.key ?? '');
    this.setValue(text);
  }

  protected pickChoice(choice: ModelSelectChoice): void {
    this.setPickedKey(choice.key);
    this.setValue(choice.name);
  }

  private setPickedKey(key: string): void {
    const keyAnswer = this.keyAnswer();
    if (!keyAnswer) this.localPickedKey.set(key);
    else if (keyAnswer().value() !== key) keyAnswer().value.set(key);
  }

  /** single choice in checkbox look: ticking sets the key (the others untick), unticking empties it */
  protected pickCourse(key: string, checked: boolean): void {
    if (checked) this.setValue(key);
    else if (this.courseValue() === key) this.setValue('');
  }

  /** whether the answer is «Andere …» (the reserved value, or a list holding it) */
  protected otherSelected(): boolean {
    if (!this.hasOther()) return false;
    const value = this.value();
    return Array.isArray(value) ? value.includes(OTHER_OPTION_VALUE) : value === OTHER_OPTION_VALUE;
  }
  protected otherValue(): string { return (this.otherAnswer()?.().value() ?? '') as string; }
  protected setOtherValue(value: string): void {
    const other = this.otherAnswer();
    if (!other) return;
    const state = other();
    state.value.set(value);
    state.markAsDirty();
    state.markAsTouched();
  }

  /** The first validation error as a `validation.*` key; empty until the user has touched the field. */
  protected errorKeys(): string[] {
    return this.errorKeysOf(this.answer());
  }

  protected errorKeysOf(answer: FieldTree<unknown>): string[] {
    const state = answer();
    if (!state.invalid() || !state.touched()) return [];
    const errors = state.errors();
    const match = ERROR_KEYS.find(([error]) => errors.some(e => e.kind === error));
    return [match ? match[1] : 'invalidValue'];
  }

  /** a single File, or File[] when the field allows several — uploaded on submit by FormSubmitService */
  protected onFilesChange(files: File[]): void {
    if (files.length === 0) this.setValue(null);
    else this.setValue(this.maxCount() > 1 ? files : files[0]);
  }
}
