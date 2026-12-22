import { computed, inject, Injectable, Injector } from '@angular/core';
import { ActionSheetController, ModalController } from '@ionic/angular';

import { PersonModel, RoleName } from '@okr/shared-models';
import { ACTION_SHEET_DIVIDER, ActionSheetAction, ActionSheetEntry, selectNestedAction } from '@okr/shared-util-angular';
import { getFullName, hasRole, isKioskOnly, publicAppOrigin } from '@okr/shared-util-core';
import { QR_CODE_I18N_KEYS } from '@okr/instruments-qr-code-util';
import { I18nService } from '@okr/shared-i18n';
import { resolveVcardCapability, VCARD_I18N_KEYS, VcardI18n } from '@okr/vcard-util';
import { HOUSEHOLD_I18N_KEYS } from '@okr/relationship-household-util';
import { VideoCallLauncherService } from '@okr/video-feature';
import { isVideoEnabledIn } from '@okr/video-util';

import { PersonStore } from './person.store';

/**
 * Which actions a list offers on a person:
 * - `full` — the person list: view/edit/delete, chat, open/close the account, contact, map, vCard;
 * - `contact` — a list that only looks people up (birthday list): view/edit, contact, map, vCard.
 */
export type PersonActionSet = 'full' | 'contact';

/**
 * The ActionSheet on a person, shared by the person list and the birthday list.
 * Provide it next to `PersonStore` (`providers: [PersonStore, PersonActionsService]`).
 *
 * Contact data comes from the address-directory projection (spec 1.19 Phase 4): favEmail/favPhone
 * are no longer on the person. `showOnMap` picks vault or projection by the caller's role itself.
 */
@Injectable()
export class PersonActionsService {
  private readonly store = inject(PersonStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly injector = inject(Injector);
  private readonly modalController = inject(ModalController);
  private readonly qrI18n = inject(I18nService).translateAll({ link_action: QR_CODE_I18N_KEYS.link_action });
  private readonly vcardI18n = inject(I18nService).translateAll(VCARD_I18N_KEYS) as VcardI18n;
  private readonly householdI18n = inject(I18nService).translateAll({ action_edit: HOUSEHOLD_I18N_KEYS.action_edit });
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;
  private readonly currentUser = computed(() => this.store.appStore.currentUser());
  /** only a memberAdmin edits; everybody else views */
  private readonly readOnly = computed(() => !this.hasRole('memberAdmin'));

  public favEmail(person: PersonModel): string {
    return this.store.appStore.getDirectoryEntry(`person.${person.okey}`)?.favEmail ?? '';
  }

  public favPhone(person: PersonModel): string {
    return this.store.appStore.getDirectoryEntry(`person.${person.okey}`)?.favPhone ?? '';
  }

  /**
   * Shows the two-level ActionSheet with the actions the user may run on the person, and runs the chosen one:
   * «Person ändern/anzeigen», «Person löschen», «Kontaktieren…», «Kopieren…», then account, household, map, vCard.
   * A group with a single action is shown as that action directly.
   */
  public async show(person: PersonModel, actionSet: PersonActionSet = 'full'): Promise<void> {
    const entries = await this.getEntries(person, actionSet);
    const action = await selectNestedAction(this.actionSheetController, this.store.i18n.as_title(), entries,
      this.store.i18n.cancel(), this.imgixBaseUrl);
    if (action) await this.execute(action, person);
  }

  private async getEntries(person: PersonModel, actionSet: PersonActionSet): Promise<ActionSheetEntry[]> {
    const i18n = this.store.i18n;
    const full = actionSet === 'full';
    const entries: ActionSheetEntry[] = [];

    // person
    if (!this.readOnly()) {
      entries.push({ action: 'person.edit', text: i18n.update(), icon: 'edit' });
      if (full && this.hasRole('admin')) {
        entries.push({ action: 'person.delete', text: i18n.delete(), icon: 'trash' });
      }
      entries.push({ action: 'person.qrCode', text: this.qrI18n.link_action(), icon: 'qrcode' });
    } else {  // registered user
      entries.push({ action: 'person.view', text: i18n.view(), icon: 'eye-on' });
    }
    entries.push(ACTION_SHEET_DIVIDER);

    // Kontaktieren…
    await this.store.appStore.loadDirectory([`person.${person.okey}`]);
    const email = this.favEmail(person);
    const phone = this.favPhone(person);
    const isUser = full ? await this.store.isPersonUser(person.okey) : false;
    const contactActions: ActionSheetAction[] = [];
    if (phone) {
      contactActions.push({ action: 'person.call', text: i18n.call_phone(), isComplete: true, icon: 'tel' });
    }
    // no direct chat or call to oneself
    if (full && isUser && person.okey !== this.currentUser()?.personKey) {
      contactActions.push({ action: 'person.chat', text: i18n.send_message(), isComplete: true, icon: 'chatbubbles' });
      // Video-Anruf (spec 1.187): same condition as the chat, plus the paid `video` block (fail-closed);
      // a kiosk-only account cannot call (the server refuses it with 'no-account')
      if (isVideoEnabledIn(this.store.appStore.appConfig()?.enabledFeatures) && !isKioskOnly(this.currentUser())) {
        contactActions.push({ action: 'person.videocall', text: i18n.action_video_call(), isComplete: true, icon: 'videocam' });
      }
    }
    if (email) {
      contactActions.push({ action: 'person.sendemail', text: i18n.send_email(), isComplete: true, icon: 'email' });
    }
    entries.push({ text: i18n.action_contact(), icon: 'chatbubbles', actions: contactActions });
    entries.push(ACTION_SHEET_DIVIDER);

    // Kopieren… — the handlers copy synchronously within the tap gesture (required for iOS clipboard access)
    const copyActions: ActionSheetAction[] = [];
    if (email) {
      copyActions.push({ action: 'person.copyemail', text: i18n.action_copy_email(), flatText: i18n.copy_email(), icon: 'copy',
        handler: () => { this.store.copy(email, i18n.copy_email_conf()); } });
    }
    if (phone) {
      copyActions.push({ action: 'person.copyphone', text: i18n.action_copy_phone(), flatText: i18n.copy_phone(), icon: 'copy',
        handler: () => { this.store.copy(phone, i18n.copy_phone_conf()); } });
    }
    if (this.hasRole('admin')) {
      const personKey = person.okey;
      copyActions.push({ action: 'person.copykey', text: i18n.action_copy_person_key(), flatText: i18n.action_copy_person_key_flat(), icon: 'copy',
        handler: () => { this.store.copy(personKey, i18n.action_copy_person_key_conf()); } });
    }
    entries.push({ text: i18n.action_copy(), icon: 'copy', actions: copyActions });
    entries.push(ACTION_SHEET_DIVIDER);

    // further actions
    if (full) {
      // open/close the user account — normally automatic on membership changes in the
      // default org, this is the manual override (spec 2026-08-12-membership-account-sync)
      if (this.hasRole('memberAdmin')) {
        entries.push(isUser
          ? { action: 'person.closeAccount', text: i18n.close_account(), icon: 'lock-closed' }
          : { action: 'person.openAccount', text: i18n.open_account(), icon: 'person-add' });
      }
      // Haushalte (spec 1.168 §7): create or edit the person's household
      if (this.hasRole('memberAdmin') || this.hasRole('privileged')) {
        entries.push({ action: 'person.household', text: this.householdI18n.action_edit(), icon: 'people' });
      }
    }
    if (person.favZipCode) {
      entries.push({ action: 'person.show', text: i18n.show_postal(), icon: 'location' });
    }
    if (resolveVcardCapability(this.currentUser()?.roles, 1).allowed) {
      entries.push({ action: 'person.vcard', text: this.vcardI18n.action_label(), icon: 'download' });
    }
    return entries;
  }

  /** Runs the selected action; the copy actions already ran in their handlers. */
  private async execute(action: string, person: PersonModel): Promise<void> {
    switch (action) {
      case 'person.view':
        await this.store.edit(person, true);
        break;
      case 'person.edit':
        await this.store.edit(person, this.readOnly());
        break;
      case 'person.delete':
        await this.store.delete(person, this.readOnly());
        break;
      case 'person.chat':
        await this.store.chat(person);
        break;
      case 'person.videocall':
        await this.injector.get(VideoCallLauncherService).start({ inviteeKeys: [person.okey], origin: 'person' });
        break;
      case 'person.sendemail':
        await this.store.sendEmail(this.favEmail(person));
        break;
      case 'person.call':
        await this.store.call(this.favPhone(person));
        break;
      case 'person.show':
        await this.store.showOnMap(person);
        break;
      case 'person.vcard':
        await this.store.exportVcard(person);
        break;
      case 'person.openAccount':
        await this.store.openUserAccount(person);
        break;
      case 'person.closeAccount':
        await this.store.closeUserAccount(person);
        break;
      case 'person.household':
        await this.editHousehold(person);
        break;
      case 'person.qrCode':
        await this.showQrCode(person);
        break;
    }
  }

  /** The QR code of the person's detail page (spec 3.66). The QR lib is loaded on demand, not with this list. */
  private async showQrCode(person: PersonModel): Promise<void> {
    const { openQrCodeForModel } = await import('@okr/instruments-qr-code-feature');
    const appStore = this.store.appStore;
    await openQrCodeForModel(this.modalController, {
      origin: publicAppOrigin(appStore.appConfig().appDomain, appStore.tenantId()),
      modelType: 'person', okey: person.okey, caption: getFullName(person.firstName, person.lastName),
    });
  }

  /** The household store is loaded on demand: a static import would pull the household modal into the person chunk. */
  private async editHousehold(person: PersonModel): Promise<void> {
    const { HouseholdStore } = await import('@okr/relationship-household-feature');
    await this.injector.get(HouseholdStore).edit(person.okey, 'admin');
  }

  private hasRole(role: RoleName): boolean {
    return hasRole(role, this.currentUser());
  }
}
