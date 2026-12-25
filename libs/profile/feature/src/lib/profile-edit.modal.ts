import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { IonAccordionGroup, IonCard, IonCardContent, IonContent, IonItem, IonLabel, ModalController } from '@ionic/angular';

import { Languages } from '@okr/shared-categories';
import { NotificationSettings, PersonModelName, UserModel } from '@okr/shared-models';
import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { notificationSettingsOf, safeStructuredClone, savedNotificationsOf } from '@okr/shared-util-core';

import { AvatarToolbar } from '@okr/avatar-feature';
import { AddressesAccordion } from '@okr/subject-address-feature';
import { applySubjectChange, joinSubjectChanges, SubjectChange } from '@okr/subject-address-util';
import { ProfileDataAccordion, ProfileNotificationsAccordion, ProfilePrivacyAccordion, ProfileSettingsAccordion } from '@okr/profile-ui';
import { PersonFormModel } from '@okr/subject-person-util';
import { dismissOverlay } from '@okr/shared-util-angular';

import { profileIntroHtml } from '@okr/profile-util';
import { ProfileStore } from './profile.store';
import { EmailSignatureAccordion } from './email-signature.accordion';

@Component({
  selector: 'okr-profile-edit-modal',
  standalone: true,
  imports: [
    Header, ChangeConfirmation, AvatarToolbar, AddressesAccordion,
    ProfileDataAccordion, ProfileSettingsAccordion, ProfileNotificationsAccordion, ProfilePrivacyAccordion, EmailSignatureAccordion,
    IonContent, IonAccordionGroup, IonCard, IonCardContent, IonItem, IonLabel
  ],
  providers: [ProfileStore],
  styles: [` @media (width <= 600px) { ion-card { margin: 5px;} } `],
  template: `
    <okr-header [i18n]="headerI18n()" [isModal]="true" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
        <okr-avatar-toolbar
            key="{{parentKey()}}"
            [title]="avatarTitle()"
            modelType="person"
            subTitle="{{ loginIdSubtitle() }}"
            [readOnly]="false"
            [showChoices]="true"
            (imageSelected)="onImageSelected($event)"
        />
      <ion-item lines="none">
        <ion-label><div [innerHTML]="introHtml()"></div></ion-label>    
      </ion-item>
      <ion-card>
        <ion-card-content class="ion-no-padding">
          <ion-accordion-group value="addresses" [multiple]="true">
            @if(personFormData(); as personFormData) {
              @if(currentUser(); as currentUser) {
                <okr-profile-data-accordion
                  [hiddenFields]="hiddenFields()"
                  [formData]="personFormData" (formDataChange)="onPersonChange($event)"
                  [currentUser]="currentUser"
                  [genders]="genders()"
                  [tags]="tags()"
                  [tenantId]="tenantId()"
                  [showForm]="showForm()"
                  [readOnly]="false"
                  [i18n]="store.i18n"
                  (valid)="formValid.set($event)" 
                  (dirty)="formDirty.set($event)"
                />
              }
            }
            <okr-addresses-accordion (subjectChanged)="onSubjectChanged($event)" [parentKey]="parentKey()" [priv]="priv()" [readOnly]="false" />
            @if(userFormData(); as userFormData) {
              <okr-profile-settings-accordion
                [formData]="userFormData" (formDataChange)="onUserChange($event)"
                [currentUser]="currentUser()"
                [readOnly]="false"
                [tags]="tags()"
                [tenantId]="tenantId()"
                [languages]="availableLanguages()"
                [startPages]="store.startPages()" [showEmergencyOnDeparture]="store.showEmergencyOnDeparture()"
                [showForm]="showForm()"
                [i18n]="store.i18n"
                (valid)="formValid.set($event)"
                (dirty)="formDirty.set($event)"
              />
            }
            @if(notificationsFormData(); as notificationsData) {
              <okr-profile-notifications-accordion
                [formData]="notificationsData"
                (formDataChange)="notificationsFormData.set($event)"
                [sources]="store.notificationSources()"
                [showForm]="showForm()"
                [readOnly]="false"
                [i18n]="store.i18n"
                (valid)="notificationsValid.set($event)"
                (dirty)="formDirty.set($event)"
              />
            }
            @if(userFormData(); as userFormData) {
              @if(personFormData(); as personFormData) {
                <okr-profile-privacy-accordion
                  [personFormData]="personFormData" (personFormDataChange)="onPersonChange($event)"
                  [formData]="userFormData" (formDataChange)="onUserChange($event)"
                  [currentUser]="currentUser()"
                  [showForm]="showForm()"
                  [readOnly]="false"
                  [tags]="tags()"
                  [i18n]="store.i18n"
                  [tenantId]="tenantId()"
                  (valid)="formValid.set($event)"
                  (dirty)="formDirty.set($event)"
                />
              }
            }
            <okr-email-signature-accordion [i18n]="store.i18n" />
          </ion-accordion-group>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `
})
export class ProfileEditModal {
  protected readonly store = inject(ProfileStore);
  private readonly modalController = inject(ModalController);

  // inputs
  // readOnly is always false for profile page as we work with the current user's own profile
  // person is read from currentUser

  // signals
  protected formDirty = signal(false);
  protected formValid = signal(false);

  // seeded once by the constructor effect, and re-seeded explicitly by cancel(). These must NOT be
  // linkedSignals: currentPerson()/currentUser() are derived from live Firestore streams, so every
  // re-emission would hand back a new object reference (or transiently undefined while the resource
  // reloads) and silently discard whatever the user has edited so far.
  protected personFormData = signal<PersonFormModel | undefined>(undefined);
  protected userFormData = signal<UserModel | undefined>(undefined);
  // spec 1.241: saved apart from the user, per source; its own valid signal, the accordions overwrite formValid
  protected notificationsFormData = signal<NotificationSettings | undefined>(undefined);
  protected notificationsValid = signal(true);
  /** what the form started from, or what the last successful save wrote */
  private savedNotifications: NotificationSettings = {};
  protected showForm = signal(true);
  private subjectChange: SubjectChange = {};

  // derived signals and fields
  protected headerTitle = computed(() => this.store.getTitleLabel(false, this.currentUser()?.okey));
  protected currentUser = computed(() => this.store.currentUser());
  // person + vault ssn/dob (spec 1.19 Phase 4) — undefined until both are loaded
  protected currentPerson = computed(() => this.store.personForm());
  protected personKey = computed(() => this.currentUser()?.personKey ?? '');
  /** fields this tenant hides in the person forms */
  protected readonly hiddenFields = computed(() => this.store.appStore.hiddenFields('person'));
  protected genders = computed(() => this.store.appStore.getCategory('gender'));
  protected tenantId = computed(() => this.store.tenantId());
  protected availableLanguages = computed(() =>
    Languages.filter((l) => !!l.abbreviation && this.store.appStore.enabledLanguageCodes().includes(l.abbreviation)));
  protected loginIdSubtitle = computed(() => {
    const loginId = this.currentUser()?.loginId;
    return loginId ? this.store.i18n.loginId_label() + ': ' + loginId : '';
  });
  protected parentKey = computed(() => `${PersonModelName}.${this.personKey()}`);
  protected avatarTitle = computed(() => this.store.person()?.firstName + ' ' + this.store.person()?.lastName);
  protected introHtml = computed(() => profileIntroHtml(this.store.i18n.intro(), this.store.appStore.appConfig()));
  protected tags = computed(() => this.store.getTags());
  protected priv = computed(() => this.store.privacySettings());
  protected showConfirmation = computed(() => this.formValid() && this.notificationsValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));
  protected readonly headerI18n = computed(() => ({
    title: this.store.getTitleLabel(false, this.currentUser()?.okey),
    placeholder: this.store.i18n.search_placeholder()
  }));


  constructor() {
    effect(() => {
      this.store.setPersonKey(this.personKey());
    });
    effect(() => {
      const person = this.currentPerson();
      const user = this.currentUser();
      if (!person || !user) return;                                     // still loading -> wait
      // each part once; cancel() finds no person while it is being read again after a save, it then follows here
      if (!untracked(this.personFormData)) {
        this.seedPerson(person);
        this.applySubjectChange(this.subjectChange);
      }
      if (!untracked(this.userFormData)) this.seedUser(user);
    });
  }

  private seedPerson(person: PersonFormModel | undefined): void {
    this.personFormData.set(safeStructuredClone(person));
    this.store.setSavedAhv(person?.ssnId);
  }

  private seedUser(user: UserModel | undefined): void {
    this.userFormData.set(safeStructuredClone(user));
    // read once, never again while editing: the reader refills an empty `invoice`
    const notifications = user && notificationSettingsOf(user);
    this.savedNotifications = user ? savedNotificationsOf(user) : {};
    this.notificationsFormData.set(notifications);
  }

  /******************************* actions *************************************** */
  public async save(): Promise<void> {
    this.formDirty.set(false);
    // what was validated and confirmed; an edit made while the writes run stays in the form and sets formDirty again
    const [person, user, notifications] = [this.personFormData(), this.userFormData(), this.notificationsFormData()];
    if (!await this.store.save(person, user) || !await this.saveNotifications(user, notifications)) {
      this.formDirty.set(true);   // stay open with the banner, so the save can be repeated
      return;
    }
    if (this.formDirty()) return;   // edited while saving: stay open, or that edit would be lost
    await dismissOverlay(this.modalController, person, 'confirm');
  }

  /** The new baseline is what was written, not the form: it may have been edited meanwhile. */
  private async saveNotifications(user: UserModel | undefined, edited: NotificationSettings | undefined): Promise<boolean> {
    if (!user || !edited) return true;
    if (!await this.store.saveNotifications(user, this.savedNotifications, edited)) return false;
    this.savedNotifications = edited;
    return true;
  }

  public async cancel(): Promise<void> {
    this.formDirty.set(false);
    this.seedPerson(this.currentPerson());  // reset to the persisted values
    this.seedUser(this.currentUser());
    this.applySubjectChange(this.subjectChange);  // the record this form was opened with may be older than «Daten extrahieren»
    // re-mount the form so its field state (touched, error notes) starts fresh
    this.showForm.set(false);
    setTimeout(() => this.showForm.set(true), 0);
  }

  /**
   * Uploads an image to Firebase storage and saves it as an avatar model in the database.
   * @param photo the avatar image (a picked file) that is uploaded to and stored in the firebase storage
   */
  public async onImageSelected(photo: File): Promise<void> {
    await this.store.saveAvatar(photo);
  }

  /** «Daten extrahieren» saved something on this record: take it over, or saving the form would undo it. */
  protected onSubjectChanged(change: SubjectChange): void {
    this.subjectChange = joinSubjectChanges(this.subjectChange, change);
    this.applySubjectChange(change);
  }

  private applySubjectChange(change: SubjectChange): void {
    this.personFormData.update((vm) => vm ? applySubjectChange(vm, change) : vm);
  }

  protected onPersonChange(formData: PersonFormModel): void {
    this.personFormData.set(formData);
  }

  protected onUserChange(formData: UserModel): void {
    this.userFormData.set(formData);
  }
}
