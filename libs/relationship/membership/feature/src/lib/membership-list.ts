import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, effect, inject, input, linkedSignal, signal, untracked } from '@angular/core';
import { ActionSheetController, IonAvatar, IonButton, IonButtons, IonContent, IonHeader, IonIcon, IonItem, IonLabel, IonList, IonMenuButton, IonPopover, IonTitle, IonToolbar, IonBackdrop, IonNote, IonReorder, IonReorderGroup, ItemReorderEventDetail } from '@ionic/angular';

import { TranslatePipe } from '@okr/shared-i18n';
import { GroupModel, MembershipModel, NameDisplay, PersonModelName, RoleName, UserModel } from '@okr/shared-models';
import { FullNamePipe, RellogPipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner, ImgDirective } from '@okr/shared-ui';
import { ACTION_SHEET_DIVIDER, ActionSheetAction, ActionSheetEntry, error, keepDefaultTrue, selectNestedAction } from '@okr/shared-util-angular';
import { DateFormat, getTodayStr, getYearList, hasRole, isKioskOnly, isOngoing, contextMenuId } from '@okr/shared-util-core';
import { isVideoEnabledIn } from '@okr/video-util';
import { SIZE_SM } from '@okr/shared-constants';

import { AvatarPipe } from '@okr/avatar-ui';
import { AbsenceIcon } from '@okr/relationship-absence-ui';
import { Menu } from '@okr/cms-menu-feature';
import { getMainContact, isAdminMember } from '@okr/subject-group-util';

import { MembershipStore } from './membership.store';
import type { MembershipExportKind } from './membership-export.modal';
import { PFX } from './scope';

/**
 * The listIds that have a `list.<listId>.title` i18n key (see src/i18n/*.json).
 * The route param :listId is user-supplied, so an unknown value (a stale bookmark, a hand-typed
 * url such as /membership/person/all, or the fall-through id 'all') must not be interpolated into
 * a translation key -- it would render a blank title and report an i18n missing-key to Sentry.
 */
const TITLED_LIST_IDS = new Set([
  'memberships', 'persons', 'orgs', 'applied', 'active', 'passive', 'cancelled', 'deceased', 'entries', 'exits'
]);
const DEFAULT_LIST_ID = 'memberships';

@Component({
  selector: 'okr-membership-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ImgDirective, TranslatePipe, AsyncPipe, SvgIconPipe, RellogPipe, AvatarPipe, FullNamePipe,
    Spinner, ListFilter, EmptyList, Menu,
    IonHeader, IonToolbar, IonButtons, IonButton, IonTitle, IonMenuButton, IonIcon,
    IonLabel, IonContent, IonItem, IonAvatar, IonList, IonPopover, IonNote, IonReorderGroup, IonReorder,
    AbsenceIcon
  ],
  styles: [`
    ion-avatar { width: 30px; height: 30px; background-color: var(--ion-color-light); }
    .reorder-hint { display: block; padding: 8px 16px 0; font-size: 0.85rem; }
  `],
  template: `
    <ion-header>
      <!-- title and context menu -->
      @if(showContextMenu()) {
      <ion-toolbar [color]="color()">
        @if(view() !== 'group') {
          <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        }
        @if (hasYearFilter()) {
          <ion-title class="ion-hide-sm-down">{{ selectedMembershipsCount()}} {{ title() | translate | async }} {{ store.i18n.title_rel() }} {{ orgName() }}</ion-title>
          <ion-title class="ion-hide-sm-up">{{ selectedMembershipsCount()}} {{ title() | translate | async }}</ion-title>
        } @else {
          <ion-title class="ion-hide-sm-down">{{ selectedMembershipsCount()}}/{{membershipsCount()}} {{ title() | translate | async }}@if (showOrgName()) { {{ store.i18n.title_rel() }} {{ orgName() }}}</ion-title>
          <ion-title class="ion-hide-sm-up">{{ selectedMembershipsCount()}} {{ title() | translate | async }}</ion-title>
        }
        @if(canChange()) {
          <ion-buttons slot="end">
            <ion-button [id]="popupId">
              <ion-icon slot="icon-only" [src]="'ellipsis-vertical' | svgIcon" />
            </ion-button>
            <ion-popover [trigger]="popupId" triggerAction="click" [showBackdrop]="true" [dismissOnSelect]="true"  (ionPopoverDidDismiss)="onPopoverDismiss($event)" >
              <ng-template>
                <ion-content>
                  <okr-menu [menuName]="contextMenuName()" [forceVisible]="groupAdmin()"/>
                </ion-content>
              </ng-template>
            </ion-popover>
          </ion-buttons>
        }
      </ion-toolbar>
      }

    <!-- search and filters -->
    @if(view() === 'group') {
      @if(membershipsCount() > 20) {
        <okr-list-filter
          (searchTermChanged)="onSearchtermChange($event)"
          (typeChanged)="onTypeSelected($event)" [types]="types()"
        />
      }
    } @else {
      @if (hasYearFilter()) {
        <okr-list-filter class="ion-hide-sm-down"
          (searchTermChanged)="onSearchtermChange($event)"
          (tagChanged)="onTagSelected($event)" [tags]="tags()"
          (typeChanged)="onTypeSelected($event)" [types]="types()"
          (categoryChanged)="onCategorySelected($event)" [categories]="membershipCategory()"
          (yearChanged)="onYearSelected($event)" [years]="years()"
        />
        <okr-list-filter class="ion-hide-sm-up"
          (searchTermChanged)="onSearchtermChange($event)"
          (yearChanged)="onYearSelected($event)" [years]="years()"
        />
      } @else {
        <okr-list-filter class="ion-hide-sm-down"
          (searchTermChanged)="onSearchtermChange($event)"
          (tagChanged)="onTagSelected($event)" [tags]="tags()"
          (typeChanged)="onTypeSelected($event)" [types]="types()"
          (categoryChanged)="onCategorySelected($event)" [categories]="membershipCategory()"
        />
        <okr-list-filter class="ion-hide-sm-up"
          (searchTermChanged)="onSearchtermChange($event)"
          (categoryChanged)="onCategorySelected($event)" [categories]="membershipCategory()"
        />
      }
    }
  </ion-header>

  <!-- list data -->
  <ion-content #content>
    @if(isLoading()) {
      <okr-spinner />
    } @else {
      @if(filteredMemberships().length === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        @if(canReorder()) {
          <ion-note class="reorder-hint">{{ store.i18n.reorder_hint() }}</ion-note>
        }
        <ion-list lines="inset">
          <!-- group view: admins and group admins drag the members into the order of the group's people sections -->
          <ion-reorder-group [disabled]="!canReorder()" (ionItemReorder)="onReorder($any($event))">
          @for(membership of shownMemberships(); track membership.okey) {
            <ion-item (click)="showActions(membership)">
              <ion-avatar slot="start">
                <img okrImg src="{{ membership.memberModelType + '.' + membership.memberKey | avatar:membership.memberModelType }}" alt="Avatar Logo" />
              </ion-avatar>
              <ion-label>
                @if(view() === 'mcat') {
                  <ion-note color="medium" style="font-size:0.75rem" class="ion-hide-sm-up">
                    {{membership.relLog | rellog}}
                  </ion-note>
                } 
                <div>
                  {{membership.memberName1 | fullName:membership.memberName2:nameDisplay()}}<okr-absence-icon [personKey]="membership.memberModelType === 'person' ? membership.memberKey : undefined" />&ngsp;
                  @if(isGroupAdmin(membership)) {
                    <ion-note color="medium">{{ store.i18n.admin_marker() }}</ion-note>
                  }
                </div>
              </ion-label>
              @if(view() === 'mcat') {
                <ion-label class="ion-hide-sm-down">{{membership.relLog | rellog}}</ion-label>
              }
              @if(view() === 'contact') {
                <ion-label>{{ getPhone(membership) }}</ion-label>
                <ion-label class="ion-hide-md-down">{{ getEmail(membership) }}</ion-label>
              }
              @if(canReorder()) {
                <ion-reorder slot="end" (click)="$event.stopPropagation()" />
              }
            </ion-item>
          }
          </ion-reorder-group>
        </ion-list>
      }
    }
  </ion-content>
    `
})
export class MembershipList {
  protected store = inject(MembershipStore);
  private actionSheetController = inject(ActionSheetController);
  private cdr = inject(ChangeDetectorRef);

  // inputs
  // persons, orgs, active, applied, passive, cancelled, deceased, entries, exits, all, memberships
  public listId = input.required<string>(); 
  public orgId = input.required<string>();
  public group = input<GroupModel | undefined>(undefined);
  public groupAdmin = input(false);
  public contextMenuName = input.required<string>();
  public color = input('secondary');
  public view = input<'contact' | 'mcat' | 'group'>('mcat');
  // keepDefaultTrue: withComponentInputBinding() would otherwise set this to undefined on standalone
  // routes (hiding the toolbar); an explicit [showContextMenu]="false" from the group still wins.
  public showContextMenu = input(true, { transform: keepDefaultTrue }); // false when the context menu is hoisted to a parent toolbar (group view)

  // filters
  protected selectedCategory = linkedSignal(() => this.store.selectedMembershipCategory());
  protected selectedTag = linkedSignal(() => this.store.selectedTag());
  protected selectedYear = linkedSignal(() => this.store.selectedYear()); 
  protected isoDate = signal(getTodayStr(DateFormat.IsoDate));

  // computed
  protected hasYearFilter = computed(() => this.listId() === 'entries' || this.listId() === 'exits' || this.listId() === 'deceased'); 
  protected membershipCategory = linkedSignal(() => this.listId() !== 'active' || this.store.isLoading() ? undefined : this.store.membershipCategory());
  protected genders = computed(() => this.store.genders());
  protected orgTypes = computed(() => this.store.orgTypes());
  protected readonly popupId = contextMenuId('c_membership_list');
  protected orgName = computed(() => this.store.orgName());
  protected admin = computed(() => getMainContact(this.group()));
  protected tags = computed(() => this.store.getTags());
  protected types = computed(() => this.listId() === 'orgs' ? this.store.orgTypes() : this.store.genders());
  protected years = computed(() => getYearList());
  protected currentUser = computed(() => this.store.appStore.currentUser());
  protected readonly nameDisplay = computed(() => this.currentUser()?.nameDisplay ?? NameDisplay.FirstLast);
  protected readOnly = computed(() => !this.canChange());
  protected selectedType = linkedSignal(() => {
    return this.listId() === 'orgs' ? this.store.selectedOrgType() : this.store.selectedGender();
  });
  private imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected groupsOfMember = computed(() => this.store.groupsOfMember())
  protected filteredMemberships = computed(() => {
    switch (this.listId()) {
      case 'orgs': return this.store.filteredOrgs() ?? [];
      case 'active': return this.store.filteredActive();
      case 'applied': return this.store.filteredApplied();
      case 'passive': return this.store.filteredPassive();
      case 'cancelled': return this.store.filteredCancelled();
      case 'deceased': return this.store.filteredDeceased();
      case 'entries': return this.store.filteredEntries();
      case 'exits': return this.store.filteredExits();
      case 'all':
      case 'memberships':
      case 'persons':
      default: return this.store.filteredPersons() ?? [];
    }
  });
  protected membershipsCount = computed(() => {
    switch (this.listId()) {
      case 'orgs': return this.store.orgsCount();
      case 'active': return this.store.activeCount();
      case 'applied': return this.store.appliedCount();
      case 'passive': return this.store.passiveCount();
      case 'cancelled': return this.store.cancelledCount();
      case 'deceased': return this.store.deceasedCount();
      case 'entries': return this.store.entriesCount();
      case 'exits': return this.store.exitsCount();
      case 'all':
      case 'memberships':
      case 'persons':
      default: return this.store.personsCount();
    }
  });
  /** the listId whose title is shown; an unknown route param falls back to the memberships list */
  private titledListId = computed(() => TITLED_LIST_IDS.has(this.listId()) ? this.listId() : DEFAULT_LIST_ID);
  protected title = computed(() => `${PFX}list.${this.titledListId()}.title`);
  /** «Aktive in Seeclub Stäfa», but just «Mitgliedschaften» */
  protected showOrgName = computed(() => this.titledListId() !== DEFAULT_LIST_ID);
  
  protected yearLabel = computed(() => {
    switch (this.listId()) {
      case 'entries': return PFX + 'list.entries.yearLabel';
      case 'exits': return PFX + 'list.exits.yearLabel';
      default: return '';
    }
  });
  /** the shown list: the store's, or — right after a drag, until the stored order arrives — the dropped order */
  protected shownMemberships = linkedSignal(() => this.filteredMemberships());
  /**
   * Drag handles: only in a group's member list, only for admins and the group's admins, and only on the
   * complete list — a filtered list has gaps, so its positions would not be the group's order.
   */
  protected canReorder = computed(() => {
    if (this.view() !== 'group' || this.listId() !== 'persons') return false;
    if (this.filteredMemberships().length !== this.membershipsCount()) return false;
    const user = this.currentUser();
    return hasRole('admin', user) || isAdminMember(this.group(), user?.personKey);
  });
  protected selectedMembershipsCount = computed(() => this.filteredMemberships().length);
  protected isLoading = computed(() => this.store.isLoading());

  protected personModelName = PersonModelName;
  
  constructor() {
    // Both effects track ONLY this component's own inputs and write the root store untracked.
    // The store is shared, and Ionic keeps a cached list page alive: on a back navigation both the
    // reattached page (e.g. `exits`) and the leaving one (`deceased`) run change detection. When the
    // effects tracked store.listId()/store.orgId(), each one rewrote the other's value and they
    // ping-ponged until Angular aborted with NG0103 (Sentry SCS-QY).
    effect(() => {
      const orgId = this.orgId();
      const orgType = this.view() === 'group' ? 'group' : 'org';
      if (orgId) {
        untracked(() => this.store.setOrgId(orgId, orgType));
      }
    });

    effect(() => {
      // Reset filters when listId changes
      const listId = this.listId();
      untracked(() => {
        if (listId && listId !== this.store.listId()) {
          this.store.setListId(listId);
          this.store.resetFilters();
        }
      });
    });
  }

  /******************************** setters (filter) ******************************************* */
  protected onSearchtermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
  }

  protected onTagSelected(tag: string): void {
    this.store.setSelectedTag(tag);
  }

  protected onTypeSelected(type: string): void {
    this.store.setSelectedGender(type);
  }

  protected onCategorySelected(category: string): void {
    this.store.setSelectedMembershipCategory(category);
  }

  protected onYearSelected(year: number): void {
    this.store.setSelectedYear(year);
  }

  /******************************* reorder *************************************** */
  protected async onReorder(ev: CustomEvent<ItemReorderEventDetail>): Promise<void> {
    const ordered = ev.detail.complete([...this.shownMemberships()]) as MembershipModel[];
    this.shownMemberships.set(ordered);
    await this.store.saveGroupMemberOrder(ordered);
  }

  /******************************* getters *************************************** */
  protected getEmail(membership: MembershipModel): string {
    return this.store.getEmail(membership) ?? '';
  }

  protected getPhone(membership: MembershipModel): string {
    return this.store.getPhone(membership) ?? '';
  }

  /******************************* actions *************************************** */
  /**
   * What «Export …» offers: the contact list of a group the address list and all details, the member list every kind
   * (Clubdesk for content admins, as its menu row was before).
   */
  private exportKinds(): MembershipExportKind[] {
    if (this.contextMenuName() === 'c-groupmembers') return ['address', 'raw'];
    const kinds: MembershipExportKind[] = ['member', 'address', 'raw', 'srv'];
    if (this.hasRole('contentAdmin')) kinds.push('clubdesk');
    return kinds;
  }

  public async onPopoverDismiss($event: CustomEvent): Promise<void> {
    const selectedMethod = $event.detail.data;
    if (!selectedMethod) return; // dismissed without choosing an item (backdrop/escape) — not an error
    switch (selectedMethod) {
      case 'add': {
        const group = this.group();
        if (group) {
          await this.store.addMemberToGroup(group, this.readOnly());
        } else {
          await this.store.add(this.readOnly());
        }
        break;
      }
      case 'memberAdd': await this.store.addNewMember(); break;
      case 'export': await this.store.chooseExport(this.filteredMemberships(), this.exportKinds()); break;
      // the single export rows before «Export …» (scripts/migrate-membership-menus.mjs), kept until every app is released
      case 'exportRaw': await this.store.export("raw", this.filteredMemberships()); break;
      case 'exportSrv': await this.store.export("srv", this.filteredMemberships()); break;
      case 'exportMembers': await this.store.export("member", this.filteredMemberships()); break;
      case 'exportClubdesk': await this.store.export("clubdesk", this.filteredMemberships()); break;
      case 'exportAddresses': await this.store.export("address", this.filteredMemberships()); break;
      case 'copyEmailAddresses': await this.store.copyEmailAddresses(this.listId(), this.readOnly()); break;
      // 'sendEmailToList': the pre-migration menu row (scripts/migrate-comm-center-menu.mjs), kept until every app is released
      case 'sendEmailToList':
      case 'commCenter': await this.store.openCommCenter(this.listId()); break;
      case 'dateAnalysis': await this.store.dateAnalysis(this.orgId()); break;
      case 'oldJuniors': await this.store.oldJuniors(this.orgId()); break;
      case 'noTeam': await this.store.noTeam(this.orgId()); break;
      case 'categoryChanges': await this.store.categoryChanges(this.orgId()); break;
      default: error(undefined, `MembershipList.onPopoverDismiss: unknown method ${selectedMethod}`);
    }
    this.cdr.markForCheck();
  }

  /**
   * Displays the two-level ActionSheet on a membership: «Person ändern/anzeigen», «Mitgliedschaft…»,
   * «Kontaktieren…», «Kopieren…». Only actions the user has permission for are shown; a group with a single
   * action is shown as that action directly. After the user selected an action, it is executed.
   * @param membership
   */
  protected async showActions(membership: MembershipModel): Promise<void> {
    await this.store.loadContact(membership);
    const entries = this.getActionEntries(membership);
    const action = await selectNestedAction(this.actionSheetController, this.store.i18n.as_title(), entries,
      this.store.i18n.cancel(), this.imgixBaseUrl);
    if (!action) return;
    await this.executeAction(action, membership);
    this.cdr.markForCheck();
  }

  /**
   * The entries of the ActionSheet, considering the user permissions.
   * @param membership
   */
  private getActionEntries(membership: MembershipModel): ActionSheetEntry[] {
    const i18n = this.store.i18n;
    const canChange = this.canChange(membership);
    const canDelete = this.canDelete(membership);
    const isGroup = !!this.group();   // group memberships can not be edited, viewed, ended or recategorised
    const isPersonMember = (membership.memberModelType ?? PersonModelName) === PersonModelName;
    const isSelf = membership.memberKey === this.currentUser()?.personKey;
    const entries: ActionSheetEntry[] = [];

    // person
    entries.push(canChange
      ? { action: 'person.edit', text: i18n.person_update(), icon: 'edit' }
      : { action: 'person.view', text: i18n.person_view(), icon: 'eye-on' });
    entries.push(ACTION_SHEET_DIVIDER);

    // Mitgliedschaft…
    const membershipActions: ActionSheetAction[] = [];
    if (!isGroup) {
      membershipActions.push(canChange
        ? { action: 'membership.edit', text: i18n.action_edit(), flatText: i18n.update_label(), icon: 'edit' }
        : { action: 'membership.view', text: i18n.action_view(), flatText: i18n.view_label(), icon: 'eye-on' });
    }
    const canEnd = (canChange || canDelete) && isOngoing(membership.dateOfExit) && !isGroup;
    if (canEnd) {
      membershipActions.push({ action: 'membership.end', text: i18n.action_end(), flatText: i18n.end_label(), icon: 'stop-circle' });
    }
    if (canDelete) {
      membershipActions.push({ action: 'membership.delete', text: i18n.action_delete(), flatText: i18n.delete_label(), icon: 'trash' });
    }
    if (canEnd) {
      membershipActions.push({ action: 'membership.changecat', text: i18n.category_change_label(), isComplete: true, icon: 'mcatchange' });
    }
    if (this.hasRole('treasurer')) {
      membershipActions.push({ action: 'invoice.create', text: i18n.invoice_create_label(), isComplete: true, icon: 'invoice' });
    }
    entries.push({ text: i18n.action_membership(), icon: 'people', actions: membershipActions });
    entries.push(ACTION_SHEET_DIVIDER);

    // Kontaktieren…
    const email = this.store.getEmail(membership);
    const phone = this.store.getPhone(membership);
    const contactActions: ActionSheetAction[] = [];
    if (phone) {
      contactActions.push({ action: 'person.call', text: i18n.call_phone(), isComplete: true, icon: 'tel' });
    }
    if (!isSelf) { // no direct chat or call to oneself
      contactActions.push({ action: 'person.chat', text: i18n.chat_open(), isComplete: true, icon: 'chatbubbles' });
      // Video-Anruf (spec 1.187): only with the paid `video` block (fail-closed); a kiosk-only account cannot call
      if (isPersonMember && isVideoEnabledIn(this.store.appStore.appConfig()?.enabledFeatures) && !isKioskOnly(this.currentUser())) {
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
      copyActions.push({ action: 'copy.email', text: i18n.action_copy_email(), flatText: i18n.copy_email_label(), icon: 'copy',
        handler: () => { this.store.copy(email, i18n.copy_email_conf()); } });
    }
    if (phone) {
      copyActions.push({ action: 'copy.phone', text: i18n.action_copy_phone(), flatText: i18n.copy_phone_label(), icon: 'copy',
        handler: () => { this.store.copy(phone, i18n.copy_phone_conf()); } });
    }
    if (isPersonMember && this.hasRole('admin')) {
      const personKey = membership.memberKey;
      copyActions.push({ action: 'copy.personKey', text: i18n.action_copy_person_key(), flatText: i18n.action_copy_person_key_flat(), icon: 'copy',
        handler: () => { this.store.copy(personKey, i18n.action_copy_person_key_conf()); } });
    }
    copyActions.push({ action: 'download.vcard', text: i18n.download_vcard(), isComplete: true, icon: 'download' });
    entries.push({ text: i18n.action_copy(), icon: 'copy', actions: copyActions });
    return entries;
  }

  /**
   * Executes the action selected on the ActionSheet. The copy actions already ran in their handlers.
   * @param action the selected action identifier
   * @param membership
   */
  private async executeAction(action: string, membership: MembershipModel): Promise<void> {
    switch (action) {
      case 'membership.delete':
        await this.store.delete(membership, this.readOnly());
        break;
      case 'membership.edit':
        await this.store.edit(membership, this.readOnly());
        break;
      case 'membership.view':
        await this.store.edit(membership, true);
        break;
      case 'person.chat':
        await this.store.chat(membership);
        break;
      case 'person.videocall':
        await this.store.videoCall(membership);
        break;
      case 'person.edit':
        await this.store.editPerson(membership, this.readOnly());
        break;
      case 'person.view':
        await this.store.editPerson(membership, true);
        break;
      case 'download.vcard':
        await this.store.downloadVcard(membership);
        break;
      case 'membership.end':
        await this.store.end(membership, undefined, this.readOnly());
        break;
      case 'membership.changecat':
        await this.store.changeMembershipCategory(membership, this.readOnly());
        break;
      case 'invoice.create':
        await this.store.createInvoice(membership);
        break;
      case 'person.sendemail':
        await this.store.sendEmail(membership);
        break;
      case 'person.call':
        await this.store.call(membership);
        break;
    }
  }

  /******************************* helpers *************************************** */
  protected hasRole(role: RoleName): boolean {
    return hasRole(role, this.store.currentUser());
  }

  protected isOngoing(membership: MembershipModel): boolean {
    return isOngoing(membership.dateOfExit);
  }

  /** True if this member is a group admin of the current group (only meaningful in the group view). */
  protected isGroupAdmin(membership: MembershipModel): boolean {
    return isAdminMember(this.group(), membership.memberKey);
  }

  /**
   * «filtered/total» persons of the given group, for a parent that shows the title itself (group view).
   * Reads no input: the parent may ask before this component's required inputs are set (NG0950).
   * @returns undefined while loading, or as long as the shared store still holds another org's members
   */
  public getPersonsCountLabel(groupKey: string): string | undefined {
    if (this.store.isLoading() || this.store.orgId() !== groupKey) return undefined;
    return `${this.store.filteredPersons().length}/${this.store.personsCount()}`;
  }

  /**
   * Check whether the current user is allowed to make changes on the data.
   * @returns true if the current user is allowed to make changes
   */
  public canChange(membership?: MembershipModel): boolean {
    if (this.view() === 'group') {
      if (hasRole('privileged', this.currentUser())) return true;
      if (hasRole('memberAdmin', this.currentUser())) return true;
      if (isAdminMember(this.group(), this.currentUser()?.personKey)) {
        // group admin may only change memberships that belong to the current group
        if (membership && membership.orgKey !== this.orgId()) return false;
        return true;
      }
    } else {
      if (hasRole('memberAdmin', this.currentUser())) return true;
    }
    return false;
  }

  protected canDelete(membership?: MembershipModel): boolean {
    if (hasRole('admin', this.currentUser())) return true;
    if (hasRole('memberAdmin', this.currentUser())) return true;
    if (this.view() === 'group') {
      if (isAdminMember(this.group(), this.currentUser()?.personKey)) {
        // group admin may only delete memberships that belong to the current group
        if (membership && membership.orgKey !== this.orgId()) return false;
        return true;
      }
    }
    return false;
  }
}
