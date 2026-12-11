import { Component, computed, effect, input, model, output, signal } from '@angular/core';
import { form } from '@angular/forms/signals';
import { IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonCol, IonGrid, IonItem, IonLabel, IonRow, IonToggle } from '@ionic/angular';

import { AvatarInfo, GroupModel, RoleName, UserModel } from '@okr/shared-models';
import { ButtonCopy, ButtonCopyI18n, Checkbox, CheckboxI18n, Chips, IconInput, TextareaInput, TextareaInputI18n, StringSelect, StringSelectI18n, TextInput, TextInputI18n , ErrorNote} from '@okr/shared-ui';
import { validateVestTree, vestErrors } from '@okr/shared-util-angular';
import { coerceBoolean, hasRole } from '@okr/shared-util-core';

import { Avatars } from '@okr/avatar-ui';
import { getGroupKeyFromName, GROUP_COLOR_LENGTH, groupValidations, GroupI18n } from '@okr/subject-group-util';
import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';

@Component({
  selector: 'okr-group-form',
  standalone: true,
  imports: [
    ErrorNote,
    TextInput, Chips, TextareaInput, Checkbox, ButtonCopy, StringSelect, Avatars, IconInput,
    IonGrid, IonRow, IonCol, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonLabel, IonItem, IonToggle
  ],
   styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
  `],
  template: `
  @if (showForm()) {
    <form novalidate>

      <ion-item lines="none">
        <ion-toggle [checked]="enhancedMode()" (ionChange)="enhancedMode.set($event.detail.checked)">
          {{ i18n().enhanced_label() }}
        </ion-toggle>
      </ion-item>

      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().attributes() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content class="ion-no-padding">
          <ion-grid>
            <ion-row>
              @if(enhancedMode() && hasRole('admin')) {
                <ion-col size="12" size-md="6">
                  <okr-text-input [i18n]="okeyI18n()"
                    [value]="okey()"
                    [readOnly]="true"
                    [copyable]="true"
                  />
                </ion-col>
              }
              @if(enhancedMode()) {
                <ion-col size="12" size-md="6">
                  @if(isNew()) {
                    <!-- Group id is derived from the (normalized) name and shown read-only.
                         The final, uniqueness-checked key is assigned on save. -->
                    <okr-text-input [i18n]="groupIdI18n()"
                      [value]="groupIdPreview()"
                      [readOnly]="true"
                      [showHelper]="true"
                    />
                  } @else {
                    <ion-item lines="none">
                      <ion-label>{{ i18n().id_label() }}: {{ okey() }}</ion-label>
                      <okr-button-copy [i18n]="buttonCopyI18n()" [value]="okey()" />
                    </ion-item>
                  }
                </ion-col>
              }
              <ion-col size="12" size-md="6">
                <okr-text-input
                  [i18n]="nameI18n()"
                  [value]="name()" (valueChange)="onFieldChange('name', $event)" [maxLength]="shortNameLength"
                  [readOnly]="isReadOnly()"
                  [showHelper]="true"
                />
                <okr-error-note [errors]="nameErrors()" />
              </ion-col>
              <!-- the group card on the website (TilesSection source 'groups'): teaser line and card colour -->
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="subTitleI18n()" [value]="subTitle()" (valueChange)="onFieldChange('subTitle', $event)"
                  [maxLength]="longNameLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                <okr-error-note [errors]="subTitleErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-text-input [i18n]="colorI18n()" [value]="color()" (valueChange)="onFieldChange('color', $event)"
                  [maxLength]="colorLength" [readOnly]="isReadOnly()" [showHelper]="true" />
                <okr-error-note [errors]="colorErrors()" />
              </ion-col>
              @if(enhancedMode()) {
                <ion-col size="12" size-md="6">
                  <okr-icon-input [i18n]="iconI18n()"
                    [icon]="icon()" (iconChange)="onFieldChange('icon', $event)"
                    (selectClicked)="iconSelectClicked.emit()"
                    [readOnly]="isReadOnly()"
                  />
                </ion-col>
              }
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>

      @if(currentUser(); as currentUser) {
        <okr-avatars name="groupAdmins"
          [avatars]="admins()" (avatarsChange)="onFieldChange('admins', $event)"
          (selectClicked)="selectPerson.emit()"
          [currentUser]="currentUser"
          [readOnly]="isReadOnly()"
          [title]="i18n().admins_title()"
          [description]="i18n().admins_description()"
        />
      }

      <!-- newsletters are created and edited in the «Newsletter» menu since 1.213; this form shows groups only -->
      <ion-card>
        <ion-card-header>
          <ion-card-title>{{ i18n().display() }}</ion-card-title>
        </ion-card-header>
        <ion-card-content>
          <ion-grid>
            <ion-row> 
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="hasContentI18n()"
                  [checked]="hasContent()" (checkedChange)="onFieldChange('hasContent', $event)"
                  [showHelper]="true"
                  [readOnly]="isReadOnly()"
                />
                <okr-error-note [errors]="hasContentErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="hasChatI18n()"
                  [checked]="hasChat()" (checkedChange)="onFieldChange('hasChat', $event)"
                  [showHelper]="true"
                  [readOnly]="isReadOnly()"
                />
                <okr-error-note [errors]="hasChatErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="hasCalendarI18n()"
                  [checked]="hasCalendar()" (checkedChange)="onFieldChange('hasCalendar', $event)"
                  [showHelper]="true"
                  [readOnly]="isReadOnly()"
                />
                <okr-error-note [errors]="hasCalendarErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="hasTasksI18n()"
                  [checked]="hasTasks()" (checkedChange)="onFieldChange('hasTasks', $event)"
                  [showHelper]="true"
                  [readOnly]="isReadOnly()"
                />
                <okr-error-note [errors]="hasTasksErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="hasFilesI18n()"
                  [checked]="hasFiles()" (checkedChange)="onFieldChange('hasFiles', $event)"
                  [showHelper]="true"
                  [readOnly]="isReadOnly()"
                />
                <okr-error-note [errors]="hasFilesErrors()" />
              </ion-col>
              <ion-col size="12" size-md="6">
                <okr-checkbox [i18n]="hasMembersI18n()"
                  [checked]="hasMembers()" (checkedChange)="onFieldChange('hasMembers', $event)"
                  [showHelper]="true"
                  [readOnly]="isReadOnly()"
                />
                <okr-error-note [errors]="hasMembersErrors()" />
              </ion-col>
              <!-- the group's own newsletter (spec 1.213 §5.4): only with the newsletter block on -->
              @if(newsletterEnabled()) {
                <ion-col size="12" size-md="6">
                  <okr-checkbox [i18n]="hasNewsletterI18n()"
                    [checked]="hasNewsletter()" (checkedChange)="onFieldChange('hasNewsletter', $event)"
                    [showHelper]="true"
                    [readOnly]="isReadOnly() || isNewsletterLocked()"
                  />
                  <okr-error-note [errors]="hasNewsletterErrors()" />
                  @if(isNewsletterLocked()) {
                    <ion-item lines="none">
                      <ion-label class="ion-text-wrap"><small>{{ i18n().newsletter_delete_blocked() }}</small></ion-label>
                    </ion-item>
                  }
                </ion-col>
              }
            </ion-row>
          </ion-grid>
        </ion-card-content>
      </ion-card>

      <!-- tbd: group hierarchy: select an org or group, fill in parentKey, parentName, parentModelType -->

      @if(enhancedMode() && (hasRole('privileged') || hasRole('memberAdmin'))) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>{{ i18n().access() }}</ion-card-title>
          </ion-card-header>
          <ion-card-content class="ion-no-padding">
            <ion-grid>
              <ion-row>
                <ion-col size="12">
                  <okr-text-input [i18n]="visibilityI18n()"
                    [value]="visibility()" (valueChange)="onFieldChange('visibility', $event)"
                    [maxLength]=100
                    [readOnly]="isReadOnly()"
                    [showHelper]="true"
                  />
                </ion-col>
                <ion-col size="12">
                  <okr-string-select [i18n]="notifyTypeI18n()"
                    [selectedString]="notifyType()" (selectedStringChange)="onFieldChange('notifyType', $event)"
                    [stringList]="notifyTypeOptions"
                    [readOnly]="isReadOnly()"
                  />
                </ion-col>
                <ion-col size="12">
                  <okr-string-select [i18n]="chatModeI18n()"
                    [selectedString]="chatMode()" (selectedStringChange)="onFieldChange('chatMode', $event)"
                    [stringList]="chatModeOptions"
                    [readOnly]="isReadOnly()"
                  />
                </ion-col>
                <ion-col size="12">
                  <okr-string-select [i18n]="postPolicyI18n()"
                    [selectedString]="postPolicy()" (selectedStringChange)="onFieldChange('postPolicy', $event)"
                    [stringList]="postPolicyOptions"
                    [readOnly]="isReadOnly()"
                  />
                </ion-col>
              </ion-row>
            </ion-grid>
          </ion-card-content>
        </ion-card>
      }

      @if(enhancedMode() && (hasRole('privileged') || hasRole('memberAdmin'))) {
        <okr-chips chipName="tag"
          [storedChips]="tags()" (storedChipsChange)="onFieldChange('tags', $event)"
          [allChips]="allTags()"
          [readOnly]="isReadOnly()"
        />
      }

      @if(enhancedMode() && hasRole('admin')) {
        <okr-textarea-input variant="card" [i18n]="notesI18n()"
          [value]="notes()" (valueChange)="onFieldChange('notes', $event)"
          [maxLength]="descriptionLength" [readOnly]="isReadOnly()"
        [errors]="notesErrors()" />
      }
    </form>
  }
  `
})
export class GroupForm {
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly shortNameLength = SHORT_NAME_LENGTH;
  protected readonly longNameLength = LONG_NAME_LENGTH;
  protected readonly colorLength = GROUP_COLOR_LENGTH;
  /** kept in step with the cap the Vest suite enforces on this field */
  protected readonly descriptionLength = DESCRIPTION_LENGTH;
  protected readonly buttonCopyI18n = computed(() => ({ copy_conf: this.i18n().copy_conf() } as ButtonCopyI18n));
  protected okeyI18n      = computed(() => ({ name: 'okey',       label: this.i18n().okey_label(),       placeholder: this.i18n().okey_placeholder(),       helper: this.i18n().okey_helper()       } as TextInputI18n));
  protected groupIdI18n   = computed(() => ({ name: 'groupId',    label: this.i18n().id_label(),    placeholder: this.i18n().id_placeholder(),    helper: this.i18n().id_helper()    } as TextInputI18n));
  protected nameI18n      = computed(() => ({ name: 'groupName',  label: this.i18n().name_label(),       placeholder: this.i18n().name_placeholder(),       helper: this.i18n().name_helper()       } as TextInputI18n));
  protected subTitleI18n  = computed(() => ({ name: 'subTitle', label: this.i18n().subTitle_label(), placeholder: this.i18n().subTitle_placeholder(), helper: this.i18n().subTitle_helper() } as TextInputI18n));
  protected colorI18n     = computed(() => ({ name: 'groupColor', label: this.i18n().color_label(), placeholder: '#59A3BF', helper: this.i18n().color_helper() } as TextInputI18n));
  protected iconI18n      = computed(() => ({ name: 'icon',       label: this.i18n().icon_label(),       placeholder: this.i18n().icon_placeholder(),       helper: this.i18n().icon_helper()       } as TextInputI18n));
  protected visibilityI18n = computed(() => ({ name: 'visibility', label: this.i18n().visibility_label(), placeholder: this.i18n().visibility_placeholder(), helper: this.i18n().visibility_helper() } as TextInputI18n));
  protected notesI18n      = computed(() => ({ name: 'notes', label: this.i18n().notes_label(), placeholder: this.i18n().notes_placeholder() } as TextareaInputI18n));
  protected notifyTypeI18n  = computed(() => ({ name: 'notifyType',   label: this.i18n().notifyType_label()  } as StringSelectI18n));
  protected chatModeI18n    = computed(() => ({ name: 'chatMode',     label: this.i18n().chatMode_label(),     helper: this.i18n().chatMode_helper()     } as StringSelectI18n));
  protected postPolicyI18n  = computed(() => ({ name: 'postPolicy',   label: this.i18n().postPolicy_label(),   helper: this.i18n().postPolicy_helper()   } as StringSelectI18n));
  protected hasContentI18n  = computed(() => ({ name: 'hasContent',   label: this.i18n().hasContent_label(),   helper: this.i18n().hasContent_helper()   } as CheckboxI18n));
  protected hasChatI18n     = computed(() => ({ name: 'hasChat',      label: this.i18n().hasChat_label(),      helper: this.i18n().hasChat_helper()      } as CheckboxI18n));
  protected hasCalendarI18n = computed(() => ({ name: 'hasCalendar',  label: this.i18n().hasCalendar_label(),  helper: this.i18n().hasCalendar_helper()  } as CheckboxI18n));
  protected hasTasksI18n    = computed(() => ({ name: 'hasTasks',     label: this.i18n().hasTasks_label(),     helper: this.i18n().hasTasks_helper()     } as CheckboxI18n));
  protected hasFilesI18n    = computed(() => ({ name: 'hasFiles',     label: this.i18n().hasFiles_label(),     helper: this.i18n().hasFiles_helper()     } as CheckboxI18n));
  protected hasMembersI18n  = computed(() => ({ name: 'hasMembers',   label: this.i18n().hasMembers_label(),   helper: this.i18n().hasMembers_helper()   } as CheckboxI18n));
  protected hasNewsletterI18n = computed(() => ({ name: 'hasNewsletter', label: this.i18n().hasNewsletter_label(), helper: this.i18n().hasNewsletter_helper() } as CheckboxI18n));

  // inputs
  public readonly i18n = input.required<GroupI18n>();
  public formData = model.required<GroupModel>();
  public currentUser = input<UserModel | undefined>();
  public showForm = input(true);   // used for initializing the form and resetting vest validations
  public readonly allTags = input.required<string>();
  public readonly tenantId = input.required<string>();
  public readonly isNew = input(false);
  /** the tenant has the newsletter block on: only then the «Newsletter» switch is offered */
  public readonly newsletterEnabled = input(false);
  /** the group's newsletter has active subscribers: the switch stays on (spec 1.213 §5.4) */
  public readonly newsletterLocked = input(false);
  public readOnly = input(true);  
  protected isReadOnly = computed(() => coerceBoolean(this.readOnly()));

 // signals
  /** Off by default: normal mode shows name, admins and the segment switches only. */
  protected enhancedMode = signal(false);

  public dirty = output<boolean>();
  public valid = output<boolean>();
  public selectPerson = output<void>();
  public iconSelectClicked = output<void>();
  public showPersonOutput = output<string>();

  constructor() { effect(() => this.valid.emit(this.groupForm().valid())); }

  // validation and errors
  // The suite needs tenantId and allTags, which validateVestTree does not pass — so the bridge
  // calls it through a closure that adds them.
  private readonly suiteWithContext = (model: GroupModel) =>
    groupValidations(model, this.tenantId(), this.allTags());
  protected readonly groupForm = form(this.formData, (path) =>
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    validateVestTree(path, this.suiteWithContext as any));
  private readonly validationResult = vestErrors(this.groupForm);
  protected hasCalendarErrors = computed(() => this.validationResult().getErrors('hasCalendar'));
  protected hasChatErrors = computed(() => this.validationResult().getErrors('hasChat'));
  protected hasContentErrors = computed(() => this.validationResult().getErrors('hasContent'));
  protected hasFilesErrors = computed(() => this.validationResult().getErrors('hasFiles'));
  protected hasMembersErrors = computed(() => this.validationResult().getErrors('hasMembers'));
  protected hasTasksErrors = computed(() => this.validationResult().getErrors('hasTasks'));
  protected notesErrors = computed(() => this.validationResult().getErrors('notes'));
  protected nameErrors = computed(() => this.validationResult().getErrors('name'));
  protected subTitleErrors = computed(() => this.validationResult().getErrors('subTitle'));
  protected colorErrors = computed(() => this.validationResult().getErrors('color'));
  protected okeyErrors = computed(() => this.validationResult().getErrors('okey'));
  protected hasNewsletterErrors = computed(() => this.validationResult().getErrors('hasNewsletter'));

  // fields
  protected readonly name = computed(() => this.formData().name ?? '');
  protected readonly subTitle = computed(() => this.formData().subTitle ?? '');
  protected readonly color = computed(() => this.formData().color ?? '');
  protected readonly okey = computed(() => this.formData().okey ?? '');
  // Live read-only preview of the key that will be derived from the name on save.
  protected groupIdPreview = computed(() => getGroupKeyFromName(this.name(), this.tenantId()));
  protected readonly icon = computed(() => this.formData().icon ?? '');

  // admin
  protected readonly admins = computed(() => this.formData().admins);

  protected readonly tags = computed(() => this.formData().tags ?? '');
  protected readonly notes = computed(() => this.formData().notes ?? '');
  protected readonly visibility = computed(() => this.formData().visibility ?? '');
  protected readonly notifyType = computed(() => this.formData().notifyType ?? 'memberOnly');
  protected readonly notifyTypeOptions = ['memberOnly', 'membersAndMatchingVisibility'];
  protected readonly chatMode = computed(() => this.formData().chatMode ?? 'shared');
  protected readonly chatModeOptions = ['shared', 'ask', 'members'];
  protected readonly postPolicy = computed(() => this.formData().postPolicy ?? 'all');
  protected readonly postPolicyOptions = ['all', 'privileged'];
  protected readonly hasContent = computed(() => this.formData().hasContent ?? true);
  protected readonly hasChat = computed(() => this.formData().hasChat ?? true);
  protected readonly hasCalendar = computed(() => this.formData().hasCalendar ?? true);
  protected readonly hasTasks = computed(() => this.formData().hasTasks ?? true);
  protected readonly hasFiles = computed(() => this.formData().hasFiles ?? true);
  protected readonly hasMembers = computed(() => this.formData().hasMembers ?? true);
  protected readonly hasNewsletter = computed(() => this.formData().hasNewsletter ?? false);
  /** locked only while it is on: a locked switch that is off would never be turned on again */
  protected readonly isNewsletterLocked = computed(() => coerceBoolean(this.newsletterLocked()) && this.hasNewsletter());

  /******************************* actions *************************************** */
  protected onFieldChange(fieldName: string, fieldValue: string | string[] | number | boolean | AvatarInfo[]): void {
    if (fieldName === 'okey') {
      fieldValue = (fieldValue as string).toLowerCase();
    }
    this.dirty.emit(true);
    this.formData.update((vm) => ({ ...vm, [fieldName]: fieldValue }));
  }

  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }

  protected showPerson(personKey: string): void {
    this.showPersonOutput.emit(personKey);
  }
}
