import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { AvailableLanguages } from '@okr/shared-models';
import { CheckboxGroup, CheckboxGroupI18n, ErrorNote, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  WEBSITE_DOMAIN_LENGTH, WEBSITE_NAME_LENGTH, WEBSITE_SITE_ID_LENGTH, WebsiteAddFormModel, websiteAddValidations,
  WebsiteReviewI18n,
} from '@okr/cms-website-util';

import { languageLabels } from './website-review.form';

/** The «Add website» form (spec 1.223): tenant, site id, name, optional domain and the languages. */
@Component({
  selector: 'okr-website-add-form',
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
                  <okr-text-input [i18n]="tenantI18n()" [value]="tenantId()"
                    (valueChange)="onFieldChange('tenantId', $event)"
                    [autofocus]="true" [maxLength]="nameLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="tenantErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="siteIdI18n()" [value]="siteId()"
                    (valueChange)="onFieldChange('siteId', $event)"
                    [maxLength]="siteIdLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="siteIdErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()"
                    (valueChange)="onFieldChange('name', $event)"
                    [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="domainI18n()" [value]="domain()"
                    (valueChange)="onFieldChange('domain', $event)"
                    [maxLength]="domainLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="domainErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-checkbox-group [i18n]="languagesI18n()" [stringList]="allLanguages" [labels]="languageLabels()"
                    [selectedStrings]="languages()" (selectedStringsChange)="onFieldChange('languages', $event)"
                    [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="languagesErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class WebsiteAddForm {
  // inputs
  public readonly i18n = input.required<WebsiteReviewI18n>();
  public formData = model.required<WebsiteAddFormModel>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly addForm = form(this.formData, (path) => validateVestTree(path, websiteAddValidations as any));
  private readonly validationResult = vestErrors(this.addForm);

  constructor() {
    effect(() => this.valid.emit(this.addForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = WEBSITE_NAME_LENGTH;
  protected readonly siteIdLength = WEBSITE_SITE_ID_LENGTH;
  protected readonly domainLength = WEBSITE_DOMAIN_LENGTH;
  protected readonly allLanguages = AvailableLanguages;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly tenantId = computed(() => this.formData()?.tenantId ?? '');
  protected readonly siteId = computed(() => this.formData()?.siteId ?? '');
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly domain = computed(() => this.formData()?.domain ?? '');
  protected readonly languages = computed(() => this.formData()?.languages ?? []);

  protected readonly tenantErrors = computed(() => this.validationResult().getErrors('tenantId'));
  protected readonly siteIdErrors = computed(() => this.validationResult().getErrors('siteId'));
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly domainErrors = computed(() => this.validationResult().getErrors('domain'));
  protected readonly languagesErrors = computed(() => this.validationResult().getErrors('languages'));

  protected readonly tenantI18n = computed(() => ({
    name: 'tenantId', label: this.i18n().add_tenant(), placeholder: '', helper: this.i18n().add_tenant_helper(),
  } as TextInputI18n));
  protected readonly siteIdI18n = computed(() => ({
    name: 'siteId', label: this.i18n().add_site_id(), placeholder: '', helper: this.i18n().add_site_id_helper(),
  } as TextInputI18n));
  protected readonly nameI18n = computed(() => ({
    name: 'name', label: this.i18n().add_name(), placeholder: '', helper: '',
  } as TextInputI18n));
  protected readonly domainI18n = computed(() => ({
    name: 'domain', label: this.i18n().add_domain(), placeholder: '', helper: this.i18n().add_domain_helper(),
  } as TextInputI18n));
  protected readonly languagesI18n = computed(() => ({
    name: 'languages', label: this.i18n().add_languages(),
  } as CheckboxGroupI18n));
  protected readonly languageLabels = computed(() => languageLabels(this.i18n()));

  protected onFieldChange(fieldName: keyof WebsiteAddFormModel, fieldValue: string | string[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
