import { Component, computed, effect, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCol, IonGrid, IonRow } from '@ionic/angular';

import { AvatarInfo, GroupModel, UserModel } from '@okr/shared-models';
import { ErrorNote, StringSelect, StringSelectI18n, TextareaInput, TextareaInputI18n, TextInput, TextInputI18n } from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, newsletterScopeOf } from '@okr/shared-util-core';

import { Avatars } from '@okr/avatar-ui';
import {
  NEWSLETTER_NAME_LENGTH, NEWSLETTER_SUBTITLE_LENGTH, NewsletterI18n, newsletterScopeOptions, newsletterValidations,
} from '@okr/relationship-newsletter-util';

/**
 * The editable fields of a newsletter (spec 1.213 §5.3): name, description (`subTitle`), scope and admins.
 * The owner is fixed and the scope «Gruppe» is offered only for a group's newsletter. No save button: the
 * edit modal saves through its change-confirmation.
 */
@Component({
  selector: 'okr-newsletter-form',
  standalone: true,
  imports: [
    TextInput, TextareaInput, StringSelect, ErrorNote, Avatars,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent,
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
                    [autofocus]="true" [maxLength]="nameLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                  <okr-error-note [errors]="nameErrors()" />
                </ion-col>
                <ion-col size="12" size-md="6">
                  <okr-string-select [i18n]="scopeI18n()"
                    [selectedString]="scope()" (selectedStringChange)="onFieldChange('newsletterScope', $event)"
                    [stringList]="scopeOptions()" [labels]="scopeLabels()" [readOnly]="isReadOnly()" />
                  <okr-error-note [errors]="scopeErrors()" />
                </ion-col>
              </ion-row>
              <ion-row>
                <ion-col size="12">
                  <okr-textarea-input [i18n]="subTitleI18n()" [value]="subTitle()" (valueChange)="onFieldChange('subTitle', $event)"
                    [maxLength]="subTitleLength" [readOnly]="isReadOnly()" [errors]="subTitleErrors()" />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>

        @if (currentUser(); as currentUser) {
          <okr-avatars name="newsletterAdmins"
            [avatars]="admins()" (avatarsChange)="onFieldChange('admins', $event)"
            (selectClicked)="selectPerson.emit()"
            [currentUser]="currentUser"
            [readOnly]="isReadOnly()"
            [title]="i18n().admins_title()"
            [description]="i18n().admins_description()"
          />
        }
      </form>
    }
  `,
})
export class NewsletterForm {
  /** kept in step with the caps the Vest suite enforces on these fields */
  protected readonly nameLength = NEWSLETTER_NAME_LENGTH;
  protected readonly subTitleLength = NEWSLETTER_SUBTITLE_LENGTH;

  // inputs
  public readonly i18n = input.required<NewsletterI18n>();
  public formData = model.required<GroupModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public readonly readOnly = input(true);
  public readonly showForm = input(true); // toggled by the parent to reset the validation state on cancel

  // outputs
  public readonly dirty = output<boolean>();
  public readonly valid = output<boolean>();
  public readonly selectPerson = output<void>();

  // signal form with the Vest suite
  protected readonly newsletterForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, newsletterValidations as any));
  private readonly validationResult = vestErrors(this.newsletterForm);
  protected readonly nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected readonly subTitleErrors = computed(() => this.validationResult().getErrors('subTitle'));
  protected readonly scopeErrors = computed(() => this.validationResult().getErrors('newsletterScope'));

  constructor() { effect(() => this.valid.emit(this.newsletterForm().valid())); }

  // fields
  protected readonly isReadOnly = computed(() => coerceBoolean(this.readOnly()));
  protected readonly name = computed(() => this.formData().name ?? '');
  protected readonly subTitle = computed(() => this.formData().subTitle ?? '');
  protected readonly scope = computed(() => newsletterScopeOf(this.formData()));
  protected readonly admins = computed(() => this.formData().admins ?? []);
  protected readonly scopeOptions = computed(() => newsletterScopeOptions(this.formData().parentModelType));
  protected readonly scopeLabels = computed(() => this.scopeOptions().map((s) => this.scopeLabel(s)));

  // per-field i18n
  protected readonly nameI18n = computed(() => ({
    name: 'newsletterName', label: this.i18n().name_label(), placeholder: this.i18n().name_placeholder(), helper: this.i18n().name_helper(),
  } as TextInputI18n));
  protected readonly subTitleI18n = computed(() => ({
    name: 'newsletterSubTitle', label: this.i18n().subTitle_label(), placeholder: this.i18n().subTitle_placeholder(),
  } as TextareaInputI18n));
  protected readonly scopeI18n = computed(() => ({
    name: 'newsletterScope', label: this.i18n().scope_label(), helper: this.i18n().scope_helper(),
  } as StringSelectI18n));

  protected onFieldChange(fieldName: 'name' | 'subTitle' | 'newsletterScope' | 'admins', fieldValue: string | AvatarInfo[]): void {
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  private scopeLabel(scope: string): string {
    switch (scope) {
      case 'group': return this.i18n().scope_group();
      case 'public': return this.i18n().scope_public();
      default: return this.i18n().scope_tenant();
    }
  }
}
