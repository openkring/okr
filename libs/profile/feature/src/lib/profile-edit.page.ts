import { Component, ComponentRef, computed, DestroyRef, effect, inject, signal, untracked, viewChild, ViewContainerRef } from '@angular/core';
import { IonAccordionGroup, IonCard, IonCardContent, IonContent, IonItem, IonLabel } from '@ionic/angular';

import { ChangeConfirmation, ChangeConfirmationI18n, Header } from '@okr/shared-ui';
import { hasRole, notificationSettingsOf, safeStructuredClone, savedNotificationsOf } from '@okr/shared-util-core';
import { DiarySourceModel, NotificationSettings, PersonModelName, UserModel } from '@okr/shared-models';
import { Languages } from '@okr/shared-categories';

import { AddressesAccordion } from '@okr/subject-address-feature';
import { applySubjectChange, joinSubjectChanges, SubjectChange } from '@okr/subject-address-util';
import { AvatarToolbar } from '@okr/avatar-feature';
import { PersonDocumentsAccordion } from '@okr/content-document-feature';
import { PersonFormModel } from '@okr/subject-person-util';
import { ProfileDataAccordion, ProfileDiaryRequestsAccordion, ProfileDiarySourcesAccordion, ProfileNotificationsAccordion, ProfilePrivacyAccordion, ProfileSettingsAccordion } from '@okr/profile-ui';
import { profileIntroHtml } from '@okr/profile-util';
import { AbsenceService } from '@okr/relationship-absence-data-access';
import { ProfileStore } from './profile.store';
import { EmailSignatureAccordion } from './email-signature.accordion';
import { AccountDeletionAccordion } from './account-deletion.accordion';
import { DataRightsAccordion } from './data-rights.accordion';
import { PasskeysAccordion } from '@okr/auth-feature';
import { MacConnectAccordion } from './mac-connect.accordion';
import { MaintenanceAccordion } from './maintenance.accordion';
import { HouseholdAccordion } from './household.accordion';
import { MandatesAccordion } from './mandates.accordion';
import { AbsencesAccordion } from './absences.accordion';
import { DonorReceiptAccordion } from './donor-receipt.accordion';
import { MyNewsletters } from '@okr/relationship-newsletter-feature';
import type { VaultProfileAccordion } from '@okr/security-vault-feature';

@Component({
  selector: 'okr-profile-edit-page',
  standalone: true,
  imports: [
    AvatarToolbar, Header, AddressesAccordion, ProfileDataAccordion,
    ChangeConfirmation, ProfileSettingsAccordion, ProfileNotificationsAccordion, ProfilePrivacyAccordion, EmailSignatureAccordion,
    DataRightsAccordion, AccountDeletionAccordion, MacConnectAccordion, MaintenanceAccordion, HouseholdAccordion, MandatesAccordion, AbsencesAccordion, DonorReceiptAccordion, MyNewsletters, PasskeysAccordion, PersonDocumentsAccordion, ProfileDiarySourcesAccordion, ProfileDiaryRequestsAccordion,
    IonContent, IonItem, IonAccordionGroup, IonLabel, IonCard, IonCardContent
  ],
  providers: [ProfileStore],
  styles: [` @media (width <= 600px) { ion-card { margin: 5px;} }`],
  template: `
    <okr-header [i18n]="{ title: headerTitle() }" [showCloseButton]="false" />
    @if(showConfirmation()) {
      <okr-change-confirmation [i18n]="changeConfirmationI18n()" (cancelClicked)="cancel()" (saveClicked)="save()" />
    }
    <ion-content class="ion-no-padding">
      <okr-avatar-toolbar
        key="{{ parentKey() }}"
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
                  [formData]="personFormData"
                  (formDataChange)="onPersonChange($event)"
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
            <okr-addresses-accordion (subjectChanged)="onSubjectChanged($event)" [parentKey]="parentKey()" description="@profile.addresses.description" [priv]="priv()" [readOnly]="false" />
            <!-- own documents, e.g. a training certificate: private bucket, not in the tenant-readable docs -->
            <okr-person-documents-accordion [personKey]="personKey()" [isOwner]="true" [readOnly]="false" />
            <!-- spec 1.168: renders only while the member belongs to a household -->
            <okr-household-accordion [i18n]="store.i18n" />
            <!-- spec 1.180: Vollmachten given and received -->
            <okr-mandates-accordion />
            @if (absenceService.isEnabled() && currentUser()?.personKey) {
              <okr-absences-accordion />
            }
            @if(userFormData(); as userFormData) {
              <okr-profile-settings-accordion
                [formData]="userFormData"
                (formDataChange)="onUserChange($event)"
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
            <!-- spec 1.169 §5.9: the user's newsletters; hidden until there is an active subscription -->
            <okr-my-newsletters />
            <!-- spec 1.77 §12.4: only in a diary app, with something to collect -->
            @if (sourcesFormData(); as sourcesData) {
              <okr-profile-diary-sources-accordion
                [formData]="sourcesData"
                (formDataChange)="sourcesFormData.set($event)"
                [columns]="store.diaryPullColumns()"
                [showForm]="showForm()"
                [readOnly]="false"
                [i18n]="store.i18n"
                (valid)="sourcesValid.set($event)"
                (dirty)="onSourcesDirty($event)"
              />
            }
            <!-- spec 1.77 §12.4, D-R5: in the profile only, and only when a diary asked -->
            @if (store.diaryRequests().length > 0) {
              <okr-profile-diary-requests-accordion
                [requests]="store.diaryRequests()"
                [busy]="store.diaryRequestBusy()"
                [i18n]="store.i18n"
                (allow)="store.answerDiaryRequest($event, true)"
                (revoke)="store.answerDiaryRequest($event, false)"
              />
            }
            @if(userFormData(); as userFormData) {
              @if(personFormData(); as personFormData) {
                <okr-profile-privacy-accordion
                  [formData]="userFormData"
                  (formDataChange)="onUserChange($event)"
                  [personFormData]="personFormData"
                  (personFormDataChange)="onPersonChange($event)"
                  [currentUser]="currentUser()"
                  [showForm]="showForm()"
                  [readOnly]="false"
                  [tags]="tags()"
                  [tenantId]="tenantId()"
                  [i18n]="store.i18n"
                  (valid)="formValid.set($event)"
                  (dirty)="formDirty.set($event)"
                />
              }
            }
            <okr-passkeys-accordion />
            <!-- «Tresor» (spec 1.196): created lazily, so no vault code or crypto lands in the profile chunk -->
            <ng-container #vaultHost />
            <okr-donor-receipt-accordion />
            <!-- privacy 1.19 Phase 5A/5B: policy acceptance, data export, data erasure -->
            <okr-data-rights-accordion [i18n]="store.i18n" />
            <okr-account-deletion-accordion [i18n]="store.i18n" />
            <okr-email-signature-accordion [i18n]="store.i18n" />
            <!-- the Mac file sync is an admin tool for now (2026-12-02 design); the callable refuses others too -->
            @if (isAdmin()) {
              <okr-mac-connect-accordion [i18n]="store.i18n" [tenantId]="tenantId()" />
            }
            <!-- Last panel on purpose: the escape hatch out of a stale cached build is the one
                 thing a member only ever opens when told to, never while editing their profile. -->
            <okr-maintenance-accordion [i18n]="store.i18n" />
          </ion-accordion-group>
        </ion-card-content>
      </ion-card>
    </ion-content>
  `
})
export class ProfileEditPage {
  protected readonly store = inject(ProfileStore);
  protected readonly absenceService = inject(AbsenceService);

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
  // the diary's pull settings: its own doc, saved beside the user (spec 1.77 §12.3)
  protected sourcesFormData = signal<DiarySourceModel | undefined>(undefined);
  protected sourcesValid = signal(true);
  private sourcesDirty = false;
  protected showForm = signal(true);
  private subjectChange: SubjectChange = {};

  // derived signals
  protected headerTitle = computed(() => this.store.getTitleLabel(false, this.currentUser()?.okey));
  protected currentUser = computed(() => this.store.currentUser());
  protected isAdmin = computed(() => hasRole('admin', this.currentUser()));
  // person + vault ssn/dob (spec 1.19 Phase 4) — undefined until both are loaded
  protected currentPerson = computed(() => this.store.personForm());
  protected personKey = computed(() => this.currentUser()?.personKey || '');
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
  protected showConfirmation = computed(() => this.formValid() && this.notificationsValid() && this.sourcesValid() && this.formDirty());
  protected readonly changeConfirmationI18n = computed(() => ({ cancel: this.store.i18n.cancel(), save: this.store.i18n.save()} as ChangeConfirmationI18n));

  // «Tresor» panel, lazily created (lazy-loading skill, Pattern A) when the vault block is enabled
  private readonly vaultHost = viewChild('vaultHost', { read: ViewContainerRef });
  private readonly vaultRef = signal<ComponentRef<VaultProfileAccordion> | undefined>(undefined);
  private readonly vaultLoading = signal(false);
  // a failed import stops further attempts while the page is open (no retry loop)
  protected readonly vaultLoadFailed = signal(false);
  private readonly vaultEnabled = computed(() => this.store.featureStore.isEnabled()('vault'));

  constructor() {
    effect(() => {
      const host = this.vaultHost();
      const enabled = this.vaultEnabled();
      const ref = untracked(() => this.vaultRef());
      if (ref && (!enabled || !host)) {
        ref.destroy();
        this.vaultRef.set(undefined);
        return;
      }
      if (!host || !enabled || ref || this.vaultLoading() || this.vaultLoadFailed()) return;
      this.vaultLoading.set(true);
      void (async () => {
        try {
          const { VaultProfileAccordion } = await import('@okr/security-vault-feature');
          if (untracked(() => this.vaultHost()) !== host || !untracked(() => this.vaultEnabled())) return;
          const created = host.createComponent(VaultProfileAccordion);
          created.changeDetectorRef.detectChanges();
          this.vaultRef.set(created);
        } catch (error) {
          console.error('ProfileEditPage: vault panel could not be loaded', error);
          this.vaultLoadFailed.set(true);
        } finally {
          this.vaultLoading.set(false);
        }
      })();
    });
    inject(DestroyRef).onDestroy(() => this.vaultRef()?.destroy());
    void this.store.loadDiarySources();   // spec 1.77 §12.4 — once per page open, never at boot
    void this.store.loadDiaryRequests();
    effect(() => {
      const sources = this.store.diarySources();
      if (sources && !untracked(this.sourcesFormData)) this.sourcesFormData.set(safeStructuredClone(sources));
    });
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
    const sources = this.sourcesFormData();
    if (sources && this.sourcesDirty) {
      if (!await this.store.saveDiarySources(sources)) {
        this.formDirty.set(true);   // the banner stays: the request has not reached the source app
        return;
      }
      this.sourcesDirty = false;
    }
    if (!await this.store.save(person, user) || !await this.saveNotifications(user, notifications)) {
      this.formDirty.set(true);   // the banner stays, so the save can be repeated
      return;
    }
    this.subjectChange = {};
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
    this.sourcesFormData.set(safeStructuredClone(this.store.diarySources()));
    this.sourcesDirty = false;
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

  protected onSourcesDirty(dirty: boolean): void {
    this.sourcesDirty = dirty;
    this.formDirty.set(dirty);
  }

  protected onUserChange(formData: UserModel): void {
    this.userFormData.set(formData);
  }
}
