import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonNote, IonRow } from '@ionic/angular';

import { Checkbox, CheckboxI18n, ErrorNote, StringSelect, StringSelectI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { coerceBoolean } from '@okr/shared-util-core';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import {
  CALENDAR_NAME_MAX, defaultIsPublic, EXTERNAL_CALENDAR_URL_MAX, externalCalendarSuite,
  type ExternalCalendarI18n, type ExternalCalendarOwner, type ExternalCalendarSubscribeData,
} from '@okr/calendar-calevent-util';

/**
 * The fields of «Externen Kalender abonnieren» (spec 1.240 §3.2): feed address, name, owner and visibility. The
 * parent modal saves through the subscribe callable; this form only edits and validates.
 */
@Component({
  selector: 'okr-external-calendar-subscribe-form',
  standalone: true,
  imports: [TextInput, StringSelect, Checkbox, ErrorNote, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonItem, IonNote],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    ion-note.privacy { white-space: normal; font-size: 0.85rem; }
  `],
  template: `
    @if (showForm()) {
      <form novalidate>
        <ion-card>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="urlI18n()" [value]="url()" (valueChange)="onFieldChange('url', $event)"
                    [autofocus]="true" inputMode="url" [maxLength]="urlLength" [showHelper]="true" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="urlErrors()" />
                  <ion-item lines="none">
                    <ion-note class="privacy">{{ i18n().privacy_hint() }}</ion-note>
                  </ion-item>
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="nameI18n()" [value]="name()" (valueChange)="onFieldChange('name', $event)"
                    [maxLength]="nameLength" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="ownerI18n()" [selectedString]="owner()" (selectedStringChange)="onOwnerChange($event)"
                    [stringList]="ownerKeys()" [labels]="ownerLabels()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="ownerErrors()" />
                </ion-col>
              </ion-row>
              <!-- a tenant calendar is for the whole tenant anyway: the choice only exists for a group calendar -->
              @if (isGroupOwner()) {
              <ion-row>
                <ion-col size="12">
                  <okr-checkbox [i18n]="isPublicI18n()" [checked]="isPublic()" (checkedChange)="onFieldChange('isPublic', $event)"
                    [toggle]="true" [showHelper]="true" [readOnly]="isReadOnly()" />
                </ion-col>
              </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>
      </form>
    }
  `,
})
export class ExternalCalendarSubscribeForm {
  // inputs
  public readonly i18n = input.required<ExternalCalendarI18n>();
  public formData = model.required<ExternalCalendarSubscribeData>();
  public readonly owners = input.required<ExternalCalendarOwner[]>();
  public readonly readOnly = input(false);
  public readonly showForm = input(true);

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected readonly subscribeForm = form(this.formData, (path) => validateVestTree(path, externalCalendarSuite as any));
  private readonly validationResult = vestErrors(this.subscribeForm);

  constructor() {
    effect(() => this.valid.emit(this.subscribeForm().valid()));
  }

  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly urlLength = EXTERNAL_CALENDAR_URL_MAX;
  protected readonly nameLength = CALENDAR_NAME_MAX;

  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly url = computed(() => this.formData()?.url ?? '');
  protected readonly name = computed(() => this.formData()?.name ?? '');
  protected readonly owner = computed(() => this.formData()?.owner ?? '');
  protected readonly isPublic = computed(() => this.formData()?.isPublic ?? false);
  protected readonly isGroupOwner = computed(() => this.owner().startsWith('group.'));
  protected readonly ownerKeys = computed(() => this.owners().map((o) => o.key));
  protected readonly ownerLabels = computed(() => this.owners().map((o) => o.label));

  protected readonly urlErrors = computed(() => this.validationResult().getErrors('url'));
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly ownerErrors = computed(() => this.validationResult().getErrors('owner'));

  protected readonly urlI18n = computed(() => ({
    name: 'url', label: this.i18n().url_label(), placeholder: this.i18n().url_placeholder(), helper: this.i18n().url_helper(),
  } as TextInputI18n));
  protected readonly nameI18n = computed(() => ({
    name: 'name', label: this.i18n().name_label(), placeholder: this.i18n().name_placeholder(), helper: this.i18n().name_helper(),
  } as TextInputI18n));
  protected readonly ownerI18n = computed(() => ({
    name: 'owner', label: this.i18n().owner_label(), helper: this.i18n().owner_helper(),
  } as StringSelectI18n));
  protected readonly isPublicI18n = computed(() => ({
    name: 'isPublic', label: this.i18n().isPublic_label(), helper: this.i18n().isPublic_helper(),
  } as CheckboxI18n));

  /** A new owner starts from its default visibility: tenant-wide for the tenant, the group only for a group. */
  protected onOwnerChange(owner: string): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, owner, isPublic: defaultIsPublic(owner) }));
  }

  protected onFieldChange(fieldName: keyof ExternalCalendarSubscribeData, fieldValue: string | boolean): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }
}
