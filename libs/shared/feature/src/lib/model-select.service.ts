import { inject, Injectable, Provider } from "@angular/core";
import { ModalController } from "@ionic/angular";

import { AppStore } from './app.store';
import { isLocation, isOrg, isPerson, isResource } from "@okr/shared-util-core";
import { AvatarInfo, GroupModel, LocationModel, OrgModel, PersonModel, ResourceModel, ResponsibilityModel } from "@okr/shared-models";
import { DEFAULT_LABEL, DEFAULT_TAGS } from "@okr/shared-constants";
import { MODEL_SELECTOR, ModelSelector, PersonSelectOptions, TAG_EDITOR, UPLOAD_PRESENTER } from "@okr/shared-util-angular";
import { UploadPresenterService } from "@okr/shared-ui";

import type { LocationSelectResult } from "./location-select.modal";
import type { PersonSelectResult } from "./person-select.modal";
import type { ResourceSelectResult } from "./resource-select.modal";
import { normalizeWhitespace } from "./location-select.store";
import { TagEditService } from "./tag-edit.service";

@Injectable({
    providedIn: 'root'
})
export class ModelSelectService implements ModelSelector {
  private readonly modalController = inject(ModalController);
  private readonly appStore = inject(AppStore);
    
/***************************  person  *************************** */
  /**
   * Opens the person-select modal. When allowCustom is true and the user types a name that
   * matches no existing person, the modal offers a custom entry (returned as kind: 'custom').
   */
  private async openPersonSelect(selectedTag = DEFAULT_TAGS, allowCustom = false, membersFirst = false, options: PersonSelectOptions = {}, multiple = false): Promise<PersonSelectResult | undefined> {
    const modal = await this.modalController.create({
      component: (await import('./person-select.modal')).PersonSelectModal,   // lazy: keeps the modal and Ionic's form controls out of startup
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: {
        selectedTag,
        currentUser: this.appStore.currentUser(),
        allowCustom,
        membersFirst,
        accountsFirst: options.accountsFirst ?? '',
        excludeKeys: options.excludeKeys ?? [],
        groupKey: options.groupKey ?? '',
        showGroupSelect: options.showGroupSelect,
        lettersOnly: options.lettersOnly ?? false,
        voice: options.voice ?? false,
        customAs: options.customAs ?? 'name',
        includeJournalGuests: options.includeJournalGuests ?? false,
        multiple,
      },
    });
    modal.present();
    const { data, role } = await modal.onWillDismiss<PersonSelectResult>();
    if (role === 'confirm' && data) {
      return data;
    }
    return undefined;
  }

  public async selectPerson(selectedTag = DEFAULT_TAGS, options: PersonSelectOptions = {}): Promise<PersonModel | undefined> {
    const result = await this.openPersonSelect(selectedTag, false, false, options);
    if (result?.kind === 'predefined' && isPerson(result.person, this.appStore.env.tenantId)) {
      return result.person;
    }
    return undefined;
  }

  /**
   * Multi-select: opens the picker with checkboxes, a select-all for the filtered list and the
   * group selector (options.groupKey preselects a group, options.showGroupSelect = false hides it).
   * Resolves the checked persons (never empty: the confirm button needs at least one check),
   * and undefined when the modal is cancelled.
   */
  public async selectPersons(selectedTag = DEFAULT_TAGS, options: PersonSelectOptions = {}): Promise<PersonModel[] | undefined> {
    const result = await this.openPersonSelect(selectedTag, false, false, options, true);
    if (result?.kind !== 'multi') return undefined;
    const tenantId = this.appStore.env.tenantId;
    return result.persons.filter(p => isPerson(p, tenantId));
  }

  /**
   * Returns an AvatarInfo for the selected person. When allowCustom is true and the user enters
   * a name that matches no existing person, a custom avatar (key '') with that name is returned.
   */
  public async selectPersonAvatar(selectedTag = DEFAULT_TAGS, label = DEFAULT_LABEL, allowCustom = false, membersFirst = false, options: PersonSelectOptions = {}): Promise<AvatarInfo | undefined> {
    const result = await this.openPersonSelect(selectedTag, allowCustom, membersFirst, options);
    if (!result || result.kind === 'multi') return undefined;
    if (result.kind === 'custom') {
      // an email to invite (customAs 'email') is not a name: handed back whole in name2, key ''
      if (options.customAs === 'email') {
        return { key: '', name1: '', name2: result.label.trim(), label, modelType: 'person', type: '', subType: '' };
      }
      const parts = normalizeWhitespace(result.label).split(' ');
      const name1 = parts.length > 1 ? parts.slice(0, -1).join(' ') : '';
      const name2 = parts[parts.length - 1] ?? result.label;
      return {
        key: '',
        name1,
        name2,
        label,
        modelType: 'person',
        type: '',
        subType: ''
      }
    }
    const person = result.person;
    return {
      key: person.okey,
      name1: person.firstName,
      name2: person.lastName,
      label,
      modelType: 'person',
      type: person.gender,
      subType: ''
    }
  }

/***************************  org  *************************** */
  public async selectOrg(selectedTag = DEFAULT_TAGS): Promise<OrgModel | undefined> {
    const modal = await this.modalController.create({
      component: (await import('./org-select.modal')).OrgSelectModal,   // lazy: keeps the modal and Ionic's form controls out of startup
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: {
        selectedTag,
        currentUser: this.appStore.currentUser(),
      },
    });
    modal.present();
    const { data, role } = await modal.onWillDismiss();
    if (role === 'confirm') {
        if (isOrg(data, this.appStore.env.tenantId)) {
            return data;
        }
    }
    return undefined;
  }

  public async selectOrgAvatar(selectedTag = DEFAULT_TAGS, label = DEFAULT_LABEL): Promise<AvatarInfo | undefined> {
    const org = await this.selectOrg(selectedTag);
    if (org) {
      return {
        key: org.okey,
        name1: '',
        name2: org.name,
        label,
        modelType: 'org',
        type: org.type,
        subType: ''
      }
    }
    return undefined;
  }

/***************************  resource  *************************** */
  /**
   * Opens the resource-select modal. With allowCustom the modal also offers the typed term when it
   * matches no resource; that answer comes back as { kind: 'custom' } instead of a model, so a
   * caller that does not ask for it keeps seeing resources only.
   */
  private async openResourceSelect(selectedTag: string, title: string | undefined, allowCustom: boolean, voice = false): Promise<ResourceModel | ResourceSelectResult | undefined> {
    const modal = await this.modalController.create({
      component: (await import('./resource-select.modal')).ResourceSelectModal,   // lazy: keeps the modal and Ionic's form controls out of startup
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: {
        selectedTag,
        title,
        allowCustom,
        voice,
        currentUser: this.appStore.currentUser(),
      },
    });
    modal.present();
    const { data, role } = await modal.onWillDismiss<ResourceModel | ResourceSelectResult>();
    if (role === 'confirm' && data) {
      if (isResource(data, this.appStore.env.tenantId)) return data;
      if ((data as ResourceSelectResult).kind === 'custom') return data as ResourceSelectResult;
    }
    return undefined;
  }

  public async selectResource(selectedTag = DEFAULT_TAGS, title?: string): Promise<ResourceModel | undefined> {
    const result = await this.openResourceSelect(selectedTag, title, false);
    return isResource(result, this.appStore.env.tenantId) ? result : undefined;
  }

  /**
   * Returns an AvatarInfo for the selected resource. When allowCustom is true and the user enters a
   * name that matches no resource, a custom avatar (key '') carrying that name is returned — the
   * Logbuch needs it for a boat that is not (yet) in the inventory.
   */
  public async selectResourceAvatar(selectedTag = DEFAULT_TAGS, label = DEFAULT_LABEL, title?: string, allowCustom = false, voice = false): Promise<AvatarInfo | undefined> {
    const result = await this.openResourceSelect(selectedTag, title, allowCustom, voice);
    if (!result) return undefined;
    if (!isResource(result, this.appStore.env.tenantId)) {
      return {
        key: '',
        name1: '',
        name2: (result as ResourceSelectResult).label,
        label,
        modelType: 'resource',
        type: '',
        subType: '',
      }
    }
    return {
      key: result.okey,
      name1: '',
      name2: result.name,
      label,
      modelType: 'resource',
      type: result.type,
      subType: result.subType,
    }
  }

  /***************************  location  *************************** */
  public async selectLocation(type = '', showMap = true, allowCustom = true, allowCurrent = false, voice = false): Promise<LocationSelectResult | undefined> {
    const modal = await this.modalController.create({
      component: (await import('./location-select.modal')).LocationSelectModal,   // lazy: keeps the modal and Ionic's form controls out of startup
      cssClass: ['modal-wide', 'modal-fixed-height'],
      componentProps: {
        type,
        showMap,
        currentUser: this.appStore.currentUser(),
        allowCustom,
        allowCurrent,
        voice,
      },
    });
    modal.present();
    const { data, role } = await modal.onWillDismiss<LocationSelectResult>();
    if (role === 'confirm' && data) {
      return data;
    }
    return undefined;
  }

  /***************************  group  *************************** */
  public async selectGroup(selectedTag = DEFAULT_TAGS): Promise<GroupModel | undefined> {
    const modal = await this.modalController.create({
      component: (await import('./group-select.modal')).GroupSelectModal,   // lazy: keeps the modal and Ionic's form controls out of startup
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: {
        selectedTag,
        currentUser: this.appStore.currentUser(),
      },
    });
    modal.present();
    const { data, role } = await modal.onWillDismiss();
    if (role === 'confirm') {
      return data as GroupModel;
    }
    return undefined;
  }

  /***************************  responsibility  *************************** */
  public async selectResponsibility(): Promise<ResponsibilityModel | undefined> {
    const currentUser = this.appStore.currentUser();
    if (!currentUser) return undefined;
    const modal = await this.modalController.create({
      component: (await import('./responsibility-select.modal')).ResponsibilitySelectModal,   // lazy: keeps the modal and Ionic's form controls out of startup
      cssClass: ['modal-narrow', 'modal-fixed-height'],
      componentProps: { currentUser },
    });
    modal.present();
    const { data, role } = await modal.onWillDismiss();
    if (role === 'confirm') {
      return data as ResponsibilityModel;
    }
    return undefined;
  }
}

/**
 * Binds MODEL_SELECTOR (used by ui-layer forms) to ModelSelectService, TAG_EDITOR (the tag
 * select modal's «Werte bearbeiten») to TagEditService, and UPLOAD_PRESENTER (UploadService's
 * progress modal and zoomed view) to UploadPresenterService. Register once in every app.config.ts.
 */
export function provideModelSelector(): Provider[] {
  return [
    { provide: MODEL_SELECTOR, useExisting: ModelSelectService },
    { provide: TAG_EDITOR, useExisting: TagEditService },
    { provide: UPLOAD_PRESENTER, useExisting: UploadPresenterService },
  ];
}
