import { AsyncPipe } from '@angular/common';
import { Component, computed, effect, inject, input, model, output } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonAvatar, IonButton, IonCard, IonCardContent, IonCol, IonGrid, IonItem, IonLabel, IonNote, IonRow } from '@ionic/angular';

import { BexioIdMask, ENV } from '@okr/shared-config';
import { ABBREVIATION_LENGTH, BEXIO_ID_LENGTH, DEFAULT_DATE, DEFAULT_GENDER, DEFAULT_ID, DEFAULT_KEY, DEFAULT_MSTATE, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_ORG_TYPE, DEFAULT_TAGS, END_FUTURE_DATE_STR, LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { CategoryListModel, MembershipModel, PrivacySettings, RoleName, UserModel, REBATE_REASON_VALUES } from '@okr/shared-models';
import { TranslatePipe } from '@okr/shared-i18n';
import { CategorySelect, Chips, DateInput, DateInputI18n, TextareaInput, TextareaInputI18n, NumberInput, NumberInputI18n, StringSelect, StringSelectI18n, TextInput, TextInputI18n , ErrorNote, ImgDirective } from '@okr/shared-ui';
import { MODEL_SELECTOR, validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { areTagsVisible, coerceBoolean, getFullName, getItemLabel, hasRole } from '@okr/shared-util-core';

import { MembershipI18n, membershipValidations } from '@okr/relationship-membership-util';
import { AvatarPipe } from '@okr/avatar-ui';

@Component({
  selector: 'okr-membership-form',
  standalone: true,
  imports: [
    ImgDirective, ErrorNote,
    AsyncPipe, TranslatePipe,
    AvatarPipe,
    TextInput, DateInput,
    Chips, TextareaInput, CategorySelect, NumberInput, StringSelect,
    IonGrid, IonRow, IonCol, IonItem, IonLabel, IonNote, IonCard, IonCardContent, IonAvatar, IonButton
  ],
  styles: [`@media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    @if (showForm()) {
      <form novalidate>

          <ion-card>
            <ion-card-content class="ion-no-padding">
              <!------------------------------------------- new membership: select member and org ------------------------------------------------->
              @if(isNew()) {
                <ion-grid>
                  <ion-row>
                    <ion-col size="9">
                      <ion-item lines="none">
                        <ion-avatar slot="start" [style.background-color]="'var(--ion-color-light)'">
                          <img okrImg src="{{ memberModelType() + '.' + memberKey() | avatar:'membership' }}" alt="Avatar of Member" />
                        </ion-avatar>
                        <ion-label>{{ memberName() }}</ion-label>
                      </ion-item>
                    </ion-col>
                    <ion-col size="3">
                      <ion-item lines="none">
                        <ion-button slot="start" fill="clear" (click)="selectMember()">{{ i18n().select() }}</ion-button>
                      </ion-item>
                    </ion-col>
                  </ion-row>
                  <ion-row>
                    <ion-col size="12">
                      <ion-item lines="none">
                        <ion-label>{{ i18n().new_desc() }}</ion-label>
                      </ion-item>
                    </ion-col>
                  </ion-row>
                  <ion-row>
                    <ion-col size="9">
                      <ion-item lines="none">
                        <ion-avatar slot="start" [style.background-color]="'var(--ion-color-light)'">
                          <img okrImg src="{{ orgAvatar() | avatar:defaultIcon() }}" alt="Avatar Logo of Organization" />
                        </ion-avatar>
                        <ion-label>{{ orgName() }}</ion-label>
                      </ion-item>
                    </ion-col>
                    <ion-col size="3">
                      <ion-item lines="none">
                      <ion-button slot="start" fill="clear" (click)="selectOrg()">{{ i18n().select() }}</ion-button>
                      </ion-item>
                    </ion-col>
                  </ion-row>
                  <ion-row>
                    @if(membershipCategories(); as categories) {
                      <ion-col size="12">
                        @if(proposalNote()) {
                          <ion-item lines="none">
                            <ion-note color="primary">{{ proposalNote() }}</ion-note>
                          </ion-item>
                        }
                        <okr-cat-select [category]="categories" [selectedItemName]="currentMembershipCategoryItem()" (selectedItemNameChange)="onFieldChange('category', $event)" [readOnly]="isReadOnly()" />
                      </ion-col>
                    }
                    <ion-col size="12">
                      <okr-date-input [i18n]="dateOfEntryI18n()" [storeDate]="dateOfEntry()" (storeDateChange)="onFieldChange('dateOfEntry', $event)" [locale]="locale()" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="dateOfEntryErrors()" />
                    </ion-col>
                  </ion-row>
                </ion-grid>
              } @else {
                <!-------------------------existing membership: category and state can not be changed here, only with separate methods ------------------------------>
                <ion-grid>
                  @if(hasRole('admin')) {
                    <ion-row>
                      <ion-col size="12" size-md="6">
                        <okr-text-input [i18n]="okeyI18n()" [value]="okey()" [readOnly]="true" [copyable]="true" />
                      </ion-col>
                    </ion-row>
                  }
                  <ion-row>
                    <ion-col size="12" size-md="6">
                      <okr-date-input [i18n]="dateOfEntryI18n()" [storeDate]="dateOfEntry()" (storeDateChange)="onFieldChange('dateOfEntry', $event)" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="dateOfEntryErrors()" />
                    </ion-col>

                    @if(dateOfExit() && dateOfExit().length > 0 && dateOfExit() !== endFutureDate) {
                      <ion-col size="12" size-md="6">
                        <okr-date-input [i18n]="dateOfExitI18n()" [storeDate]="dateOfExit()" (storeDateChange)="onFieldChange('dateOfExit', $event)" [readOnly]="isReadOnly()" />
                        <okr-error-note [errors]="dateOfExitErrors()" />
                      </ion-col>
                    }
                  </ion-row>
                  <ion-row>
                    <ion-col size="12" size-md="6">
                      <ion-item lines="none">
                        <ion-label>{{ i18n().category_label() }}:</ion-label>
                        <ion-label>{{ categoryLabel() | translate | async }}</ion-label>
                      </ion-item>
                      <ion-item lines="none">
                        <ion-note>{{ i18n().category_helper() }}</ion-note>
                      </ion-item>
                    </ion-col>
                    <ion-col size="12" size-md="6">
                      <ion-item lines="none">
                        <ion-label>{{ i18n().member_state_label() }}:</ion-label>
                        <ion-label>{{ membershipState() }}</ion-label>
                      </ion-item>
                      <ion-item lines="none">
                        <ion-note>{{ i18n().member_state_helper() }}</ion-note>
                      </ion-item>
                    </ion-col>

                    @if(canSeeFinancials()) {
                      <ion-col size="12" size-md="6">
                        <okr-number-input [i18n]="rebateI18n()" [value]="rebate()" (valueChange)="onFieldChange('rebate', $event)" [maxLength]=6 [readOnly]="isReadOnly()" />
                      </ion-col>
                      <ion-col size="12" size-md="6">
                        <okr-string-select [i18n]="rebateReasonI18n()" [selectedString]="rebateReason()" (selectedStringChange)="onFieldChange('rebateReason', $event)" [readOnly]="readOnly()" [stringList]="rebateReasons()" [labels]="rebateReasonLabels()" />
                      </ion-col>
                    }
                  </ion-row>
                </ion-grid>
              }

              <!--------------------------------------------------- properties --------------------------------------------------->
              <ion-grid>
                <ion-row>
                  <!-- memberAdmin maintains the memberId; everyone else only sees it once it is set, read-only -->
                  @if(hasRole('memberAdmin')) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="memberIdI18n()" [value]="memberId()" (valueChange)="onFieldChange('memberId', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="memberIdErrors()" />
                    </ion-col>
                  } @else if(memberId().length > 0) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="memberIdI18n()" [value]="memberId()" [maxLength]=20 [readOnly]="true" />
                    </ion-col>
                  }

                  @if(canSeeFinancials()) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="memberBexioIdI18n()" [value]="memberBexioId()" (valueChange)="onFieldChange('memberBexioId', $event)" [maxLength]="bexioIdLength" [mask]="bexioMask" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="memberBexioIdErrors()" />
                    </ion-col>
                  }

                  <!-- same as memberId: maintained by memberAdmin, read-only and only shown when set for everyone else -->
                  @if(hasRole('memberAdmin')) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="memberAbbreviationI18n()" [value]="memberAbbreviation()" (valueChange)="onFieldChange('memberAbbreviation', $event)" [maxLength]="abbreviationLength" [readOnly]="isReadOnly()" />
                      <okr-error-note [errors]="memberAbbreviationErrors()" />
                    </ion-col>
                  } @else if(memberAbbreviation().length > 0) {
                    <ion-col size="12" size-md="6">
                      <okr-text-input [i18n]="memberAbbreviationI18n()" [value]="memberAbbreviation()" [maxLength]=20 [readOnly]="true" />
                    </ion-col>
                  }

                  @if(hasRole('memberAdmin')) {
                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="memberNickNameI18n()" [value]="memberNickName()" (valueChange)="onFieldChange('memberNickName', $event)" [maxLength]="longNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="memberNickNameErrors()" />
                  </ion-col>

                  <ion-col size="12" size-md="6">
                    <okr-text-input [i18n]="orgFunctionI18n()" [value]="orgFunction()" (valueChange)="onFieldChange('orgFunction', $event)" [maxLength]="shortNameLength" [readOnly]="isReadOnly()" />
                    <okr-error-note [errors]="orgFunctionErrors()" />
                  </ion-col>
                  }
                </ion-row>
              </ion-grid>
            </ion-card-content>
          </ion-card>

          @if(areTagsVisible()) {
            <okr-chips chipName="tag" [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)" [allChips]="allTags()" [readOnly]="isReadOnly()" />
          }

          @if(hasRole('admin')) {
            <okr-textarea-input variant="card" [i18n]="notesI18n()" [value]="notes()" (valueChange)="onFieldChange('notes', $event)" [readOnly]="isReadOnly()" />
          }
        </form>
      }
  `
})
export class MembershipForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly bexioIdLength = BEXIO_ID_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly abbreviationLength = ABBREVIATION_LENGTH;
  private readonly modelSelector = inject(MODEL_SELECTOR);
  private readonly tenantId = inject(ENV).tenantId;

  // i18n — all field translations come from the i18n input
  protected okeyI18n = computed(() => ({ name: 'okey', label: this.i18n().key(), placeholder: '', helper: '' }) as TextInputI18n);
  protected memberIdI18n = computed(() => ({ name: 'memberId', label: this.i18n().memberId_label(), placeholder: this.i18n().memberId_placeholder(), helper: this.i18n().memberId_helper() }) as TextInputI18n);
  protected memberBexioIdI18n = computed(() => ({ name: 'member_bexioid', label: this.i18n().bexioId_label(), placeholder: this.i18n().bexioId_placeholder(), helper: this.i18n().bexioId_helper() }) as TextInputI18n);
  protected memberAbbreviationI18n = computed(() => ({ name: 'memberAbbreviation', label: this.i18n().abbreviation_label(), placeholder: this.i18n().abbreviation_placeholder(), helper: this.i18n().abbreviation_helper() }) as TextInputI18n);
  protected memberNickNameI18n = computed(() => ({ name: 'memberNickName', label: this.i18n().nickName_label(), placeholder: this.i18n().nickName_placeholder(), helper: this.i18n().nickName_helper() }) as TextInputI18n);
  protected orgFunctionI18n = computed(() => ({ name: 'orgFunction', label: this.i18n().org_function_label(), placeholder: this.i18n().org_function_placeholder(), helper: this.i18n().org_function_helper() }) as TextInputI18n);
  protected rebateI18n = computed(() => ({ name: 'rebate', label: this.i18n().rebate_label(), placeholder: this.i18n().rebate_placeholder(), helper: this.i18n().rebate_helper() } as NumberInputI18n));
  protected notesI18n = computed(() => ({ name: 'notes', label: this.i18n().notes_label(), placeholder: this.i18n().notes_placeholder() } as TextareaInputI18n));
  protected dateOfEntryI18n = computed(() => ({ name: 'dateOfEntry', label: this.i18n().dateOfEntry_label(), placeholder: this.i18n().dateOfEntry_placeholder(), helper: this.i18n().dateOfEntry_helper() } as DateInputI18n));
  protected dateOfExitI18n   = computed(() => ({ name: 'dateOfExit',   label: this.i18n().dateOfExit_label(),   placeholder: this.i18n().dateOfExit_placeholder(),   helper: this.i18n().dateOfExit_helper()   } as DateInputI18n));
  protected rebateReasonI18n = computed(() => ({ name: 'rebateReason', label: this.i18n().rebate_reason() } as StringSelectI18n));

  // inputs
  public readonly i18n = input.required<MembershipI18n>();
  public readonly formData = model.required<MembershipModel>();
  public readonly currentUser = input<UserModel | undefined>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  // optional: a group membership has no category list, and not every tenant uses the
  // shared 'mcat' definition — the form then simply shows no category picker
  public membershipCategories = input<CategoryListModel | undefined>();
  /** the tenant's `rebate_reason` list; undefined = the built-in reasons (REBATE_REASON_VALUES) */
  public rebateReasonCategory = input<CategoryListModel | undefined>();
  public readonly allTags = input.required<string>();
  public readonly priv = input.required<PrivacySettings>();
  /** an already translated hint above the category picker, e.g. the category proposed by an application */
  public readonly proposalNote = input('');
  public readOnly = input<boolean>(true);
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

  // signals
  public dirty = output<boolean>();
  public valid = output<boolean>();

  // The suite needs the tenant and the tags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them (same context as validationResult below).
  private readonly suiteWithContext = (model: MembershipModel) =>
    membershipValidations(model, this.tenantId, this.allTags());
  protected readonly membershipForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));

  // validation and errors
  private readonly validationResult = vestErrors(this.membershipForm);
  protected dateOfEntryErrors = computed(() => this.validationResult().getErrors('dateOfEntry'));
  protected dateOfExitErrors = computed(() => this.validationResult().getErrors('dateOfExit'));
  protected memberAbbreviationErrors = computed(() => this.validationResult().getErrors('memberAbbreviation'));
  protected memberBexioIdErrors = computed(() => this.validationResult().getErrors('memberBexioId'));
  protected memberIdErrors = computed(() => this.validationResult().getErrors('memberId'));
  protected memberNickNameErrors = computed(() => this.validationResult().getErrors('memberNickName'));
  protected orgFunctionErrors = computed(() => this.validationResult().getErrors('orgFunction'));

  // fields
  protected isNew = computed(() => !this.formData().okey);
  protected readonly memberKey = computed(() => this.formData().memberKey ?? '');
  protected memberName1 = computed(() => this.formData().memberName1 ?? DEFAULT_NAME);
  protected memberName2 = computed(() => this.formData().memberName2 ?? DEFAULT_NAME);
  protected readonly memberName = computed(() => getFullName(this.formData().memberName1, this.formData().memberName2, this.currentUser()?.nameDisplay));
  protected memberModelType = computed(() => this.formData().memberModelType ?? 'person');
  protected memberGender = computed(() => this.formData().memberType ?? DEFAULT_GENDER);
  protected memberOrgType = computed(() => this.formData().memberType ?? DEFAULT_ORG_TYPE);
  protected readonly memberNickName = computed(() => this.formData().memberNickName ?? DEFAULT_NAME);
  protected readonly memberAbbreviation = computed(() => this.formData().memberAbbreviation ?? '');
  protected memberZipCode = computed(() => this.formData().memberZipCode ?? '');
  protected readonly memberBexioId = computed(() => this.formData().memberBexioId ?? '');
  protected orgKey = computed(() => this.formData().orgKey ?? DEFAULT_KEY);
  protected defaultIcon = computed(() => this.formData().orgModelType);
  protected orgAvatar = computed(() => `${this.formData().orgModelType}.${this.orgKey()}`);
  protected readonly orgName = computed(() => this.formData().orgName ?? '');
  protected memberId = computed(() => this.formData().memberId ?? DEFAULT_ID);
  protected readonly dateOfEntry = computed(() => this.formData().dateOfEntry ?? DEFAULT_DATE);
  protected readonly dateOfExit = computed(() => this.formData().dateOfExit ?? DEFAULT_DATE);
  protected readonly currentMembershipCategoryItem = computed(() => this.formData().category ?? '');
  // the configured category item (e.g. A1, J, K); resolved to its i18n key if the category is translated
  protected categoryLabel = computed(() => {
    const categories = this.membershipCategories();
    return categories ? getItemLabel(categories, this.formData().category) : this.formData().category;
  });
  protected readonly orgFunction = computed(() => this.formData().orgFunction ?? '');
  protected order = computed(() => this.formData().order ?? 0);
  protected relLog = computed(() => this.formData().relLog ?? '');
  protected relIsLast = computed(() => this.formData().relIsLast ?? true);
  protected readonly rebate = computed(() => this.formData().rebate ?? 0);
  protected rebateReason = computed(() => this.formData().rebateReason ?? 'none');
  protected readonly tags = computed(() => this.formData().tags ?? DEFAULT_TAGS);
  protected readonly notes = computed(() => this.formData().notes ?? DEFAULT_NOTES);
  protected membershipState = computed(() => this.formData().state ?? DEFAULT_MSTATE);
  public readonly locale = input.required<string>();
  protected okey = computed(() => this.formData().okey ?? '');

  // passing constants to template
  protected bexioMask = BexioIdMask;
  protected endFutureDate = END_FUTURE_DATE_STR;
  // The tenant's own reasons when it has a `rebate_reason` list, else the built-in ones. A built-in
  // name keeps its translated label; a tenant-defined name is shown as it is written in the list.
  protected rebateReasons = computed<string[]>(() => {
    const items = this.rebateReasonCategory()?.items ?? [];
    return items.length > 0 ? items.map(item => item.name) : [...REBATE_REASON_VALUES];
  });
  protected rebateReasonLabels = computed(() => {
    const i = this.i18n();
    const builtIn: Record<string, string> = {
      edu: i.rebate_reasons_edu(), family: i.rebate_reasons_family(), custom: i.rebate_reasons_custom(),
      hardship: i.rebate_reasons_hardship(), support: i.rebate_reasons_support(),
    };
    return this.rebateReasons().map(name => builtIn[name] ?? name);
  });

  constructor() {
    effect(() => {
      const isValid = this.membershipForm().valid();
      // a disabled save button is otherwise silent — name the offending fields
      if (!isValid) console.warn('MembershipForm: form is invalid:', this.validationResult().getErrors());
      this.valid.emit(isValid);
    });
  }

  /******************************* actions *************************************** */
  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number): void {
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
    this.dirty.emit(true);
  }

  protected async selectMember(): Promise<void> {
    if (this.memberModelType() === 'person') {
      this.selectPerson();
    } else {
      this.selectOrg();
    }
  }

  protected async selectPerson(): Promise<void> {
    const person = await this.modelSelector.selectPerson();
    if (person) {
      this.formData.update((vm) => ({
        ...vm,
        memberKey: person.okey,
        memberName1: person.firstName,
        memberName2: person.lastName,
        memberModelType: 'person',
        memberType: person.gender,
        // person.dateOfBirth was stripped (spec 1.19 Phase 4): reset the birth year;
        // the membership store resolves it from the vault on save.
        memberBirthYear: '',
        memberIsDeceased: person.isDeceased ?? false,
        memberDeathYear: person.deathYear ?? '',
        memberZipCode: person.favZipCode,
        memberBexioId: person.bexioId
      }));
    }
  }

  protected async selectOrg(): Promise<void> {
    const org = await this.modelSelector.selectOrg('all');
    if (org) {
      this.formData.update((vm) => ({
        ...vm,
        orgKey: org.okey,
        orgName: org.name,
      }));
    }
  }

  /******************************* helpers *************************************** */
  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  /**
   * Fee-related fields (rebate, rebate reason, Bexio id) are only shown to the roles that
   * actually maintain the member fees. A plain registered member must not see them.
   */
  protected canSeeFinancials(): boolean {
    return this.hasRole('memberAdmin') || this.hasRole('treasurer');
  }

  protected areTagsVisible(): boolean {
    return areTagsVisible(this.currentUser(), this.priv(), this.tags(), this.isReadOnly())  ;
  }
}
