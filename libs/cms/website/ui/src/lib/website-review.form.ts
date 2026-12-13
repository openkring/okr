import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { AvailableLanguages } from '@okr/shared-models';
import { CheckboxGroup, CheckboxGroupI18n, ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean, fill } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  WEBSITE_NAME_LENGTH, WEBSITE_TAGLINE_LENGTH, WebsiteReviewEditFormModel, websiteReviewEditValidations, WebsiteReviewI18n,
} from '@okr/cms-website-util';

/** The language names, parallel to AvailableLanguages. */
export function languageLabels(i18n: WebsiteReviewI18n): string[] {
  const names: Record<string, () => string> = {
    de: i18n.review_language_de, en: i18n.review_language_en, fr: i18n.review_language_fr,
    es: i18n.review_language_es, it: i18n.review_language_it,
  };
  return AvailableLanguages.map((code) => names[code]?.() ?? code);
}

/**
 * The operator's edit of one website (spec 1.223): name, languages (add only), the German tagline and one tagline
 * per further language. Domain and the server fields are not editable here.
 */
@Component({
  selector: 'okr-website-review-form',
  standalone: true,
  imports: [TextInput, CheckboxGroup, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()"
                    (valueChange)="onFieldChange('name', $event)"
                    [autofocus]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-checkbox-group [i18n]="languagesI18n()" [stringList]="allLanguages" [labels]="languageLabels()"
                    [selectedStrings]="languages()" (selectedStringsChange)="onFieldChange('languages', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="languagesErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="taglineI18n()" [value]="tagline()"
                    (valueChange)="onFieldChange('tagline', $event)"
                    [maxLength]="taglineLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="taglineErrors()" />
                </ion-col>
                @for (lang of translatedLanguages(); track lang.code) {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="lang.i18n" [value]="lang.value"
                      (valueChange)="onTaglineChange(lang.code, $event)"
                      [maxLength]="taglineLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="taglineErrorsOf(lang.code)" />
                  </ion-col>
                }
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class WebsiteReviewForm {
  // inputs
  public readonly i18n = input.required<WebsiteReviewI18n>();
  public formData = model.required<WebsiteReviewEditFormModel>();
  /** the stored languages: the edit may add to them, never remove one */
  public readonly originalLanguages = input<string[]>([]);
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // the suite needs the stored languages, which validateVestTree does not pass: the bridge adds them
  private readonly suiteWithContext = (m: WebsiteReviewEditFormModel) => websiteReviewEditValidations(m, this.originalLanguages());
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly editForm = form(this.formData, (path) => validateVestTree(path, this.suiteWithContext as any));
  private readonly validationResult = vestErrors(this.editForm);

  constructor() {
    effect(() => this.valid.emit(this.editForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = WEBSITE_NAME_LENGTH;
  protected readonly taglineLength = WEBSITE_TAGLINE_LENGTH;
  protected readonly allLanguages = AvailableLanguages;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly languages = computed(() => this.formData()?.languages ?? []);
  protected readonly tagline = computed(() => this.formData()?.tagline ?? '');
  private readonly taglines = computed(() => this.formData()?.taglineI18n ?? {});

  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly languagesErrors = computed(() => this.validationResult().getErrors('languages'));
  protected readonly taglineErrors = computed(() => this.validationResult().getErrors('tagline'));
  /** the errors of one translated tagline only (the suite files them as `taglineI18n.<lang>`) */
  protected taglineErrorsOf(lang: string): string[] { return this.validationResult().getErrors(`taglineI18n.${lang}`); }

  protected readonly languageLabels = computed(() => languageLabels(this.i18n()));
  /** one tagline field per selected language besides German */
  protected readonly translatedLanguages = computed(() => {
    const labels = this.languageLabels();
    return AvailableLanguages
      .map((code, i) => ({ code, label: labels[i] }))
      .filter(({ code }) => code !== 'de' && this.languages().includes(code))
      .map(({ code, label }) => ({
        code,
        value: this.taglines()[code] ?? '',
        i18n: { name: `tagline-${code}`, label: fill(this.i18n().edit_tagline_language(), { language: label }), placeholder: '', helper: '' } as TextInputI18n,
      }));
  });

  protected readonly nameI18n = computed(() => ({
    name: 'name', label: this.i18n().edit_name(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly languagesI18n = computed(() => ({
    name: 'languages', label: this.i18n().edit_languages(), helper: this.i18n().edit_languages_helper(),
  } as CheckboxGroupI18n));
  protected readonly taglineI18n = computed(() => ({
    name: 'tagline', label: this.i18n().edit_tagline(), placeholder: '', helper: '',
  } as TextInputI18n));

  protected onFieldChange(fieldName: 'name' | 'languages' | 'tagline', fieldValue: string | string[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected onTaglineChange(code: string, value: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, taglineI18n: { ...(vm.taglineI18n ?? {}), [code]: value } }));
  }
}
