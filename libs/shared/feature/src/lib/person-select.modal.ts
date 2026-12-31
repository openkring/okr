import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, input, linkedSignal, signal } from '@angular/core';
import {
  IonAvatar, IonCheckbox, IonContent, IonIcon, IonInfiniteScroll, IonInfiniteScrollContent, IonItem, IonItemDivider,
  IonLabel, IonList, IonSegment, IonSegmentButton, IonSelect, IonSelectOption, ModalController
} from '@ionic/angular';

import { OrgModel, OrgModelName, PersonModel, PersonModelName, UserModel } from '@okr/shared-models';
import { TranslatePipe } from '@okr/shared-i18n';
import { FullNamePipe, SvgIconPipe } from '@okr/shared-pipes';
import { ChangeConfirmation, ChangeConfirmationI18n, EmptyList, Header, Spinner, ImgDirective } from '@okr/shared-ui';

import { AvatarPipe } from '@okr/avatar-ui';
import { AbsenceIcon } from '@okr/relationship-absence-ui';
import { dismissOverlay } from '@okr/shared-util-angular';
import { orgRecipientKey, PersonCustomAs } from '@okr/shared-util-core';

import { groupOrgContacts, OrgContact } from './org-contacts.util';
import { OrgSelectStore } from './org-select.store';
import { PersonSelectStore } from './person-select.store';

export type PersonSelectResult =
  | { kind: 'predefined'; person: PersonModel }
  | { kind: 'custom'; label: string }
  /** Only with `multiple`: the checked persons (and, with `withOrgs`, orgs), in the order the picker lists them. */
  | { kind: 'multi'; persons: PersonModel[]; orgs?: OrgModel[] };

/** What the list shows; the choice is only offered with `multiple` and `withOrgs`. */
type PersonSelectSegment = 'person' | 'org';

/** Rows added to the DOM per infinite-scroll step. */
const PAGE_SIZE = 50;

@Component({
  selector: 'okr-person-select-modal',
  standalone: true,
  imports: [
    ImgDirective, Header, Spinner, NgTemplateOutlet,
    AsyncPipe, TranslatePipe, FullNamePipe, AvatarPipe, EmptyList, SvgIconPipe,
    IonContent, IonItem, IonItemDivider, IonLabel, IonAvatar, IonList, IonIcon,
    IonSelect, IonSelectOption, IonCheckbox, ChangeConfirmation,
    IonInfiniteScroll, IonInfiniteScrollContent, IonSegment, IonSegmentButton,
    AbsenceIcon
  ],
  providers: [PersonSelectStore, OrgSelectStore],
  styles: [`
    .item { padding: 0px; min-height: 40px; }
    ion-avatar { margin-top: 0px; margin-bottom: 0px; }
    ion-list { padding: 0px; }
    ion-checkbox.row-check { margin-inline-end: 12px; }
    .contacts-toggle, .contact { --padding-start: 48px; }
    ion-segment { margin: 8px 0; }
    /* the modal sets --border-* (modals.scss); ion-segment-button reads the same variables */
    ion-segment-button { --border-width: 0; --border-style: none; min-width: 0; }
  `],
  template: `
    <okr-header
      [searchTerm]="searchTerm()"
      (searchTermChange)="onSearchTermChange($event)"
      [isSearchable]="true"
      [lettersOnly]="lettersOnly()"
      [i18n]="{ title: headerTitle() }"
      [isModal]="true"
    />
    @if(multiple() && checkedCount() > 0) {
      <!-- multi-select: the standard confirmation bar takes the checked rows (of both segments); cancel clears the checks -->
      <okr-change-confirmation [i18n]="confirmationI18n()" (saveClicked)="confirmMulti()" (cancelClicked)="clearChecks()" />
    }
    <ion-content>
      @if(hasOrgSegment()) {
        <ion-segment [value]="segment()" (ionChange)="segment.set($any($event).detail.value)">
          <ion-segment-button value="person"><ion-label>{{ store.i18n.segment_person() }}</ion-label></ion-segment-button>
          <ion-segment-button value="org"><ion-label>{{ store.i18n.segment_org() }}</ion-label></ion-segment-button>
        </ion-segment>
      }
      @if(multiple()) {
        <ion-list lines="full">
          <ion-item class="item">
            <!-- select-all acts on the list as currently filtered (search term, tag, group) -->
            <ion-checkbox class="all-check" labelPlacement="end" justify="start"
              [checked]="isAllSelected()"
              [indeterminate]="isIndeterminate()"
              [disabled]="visibleKeys().length === 0"
              (ionChange)="toggleAll($any($event).detail.checked)">{{ store.i18n.person_select_all() }}</ion-checkbox>
          </ion-item>
        </ion-list>
      }
      @if(isGroupSelectVisible() && segment() === 'person') {
        <ion-list lines="full">
          <ion-item class="item">
            <ion-select [label]="store.i18n.person_group()" interface="popover"
              [value]="store.groupKey()"
              (ionChange)="onGroupChange($any($event).detail.value)">
              <ion-select-option value="">{{ store.i18n.person_group_all() }}</ion-select-option>
              @for(group of groups(); track group.okey) {
                <ion-select-option [value]="group.okey">{{ group.name }}</ion-select-option>
              }
            </ion-select>
          </ion-item>
        </ion-list>
      }
      @if(isLoading()) {
        <okr-spinner />
      } @else if(segment() === 'org') {
        @if(filteredOrgs().length === 0) {
          <okr-empty-list [message]="store.i18n.org_empty()" />
        } @else {
          <ion-list lines="none">
            @for(org of renderedOrgs(); track org.okey) {
              <ion-item class="item">
                <ion-checkbox slot="start" class="row-check"
                  [attr.aria-label]="org.name"
                  [checked]="checkedKeys().has(orgKey(org))"
                  (ionChange)="toggle(orgKey(org), $any($event).detail.checked)" />
                <ion-avatar slot="start">
                  <img okrImg src="{{ orgKey(org) | avatar:orgDefaultIcon }}" alt="Avatar Logo" />
                </ion-avatar>
                <ion-label>{{ org.name }}</ion-label>
              </ion-item>
              @let contacts = orgContacts().get(org.okey) ?? [];
              @if(contacts.length > 0) {
                <!-- the org's checkbox is its own address; the persons who work there are checked one by one -->
                <ion-item class="item contacts-toggle" button [detail]="false"
                  [attr.aria-expanded]="openOrgKeys().has(org.okey)" (click)="toggleContacts(org.okey)">
                  <ion-label>{{ store.i18n.recipient_contacts() }} ({{ contactCount(contacts) }})</ion-label>
                  <ion-icon slot="end" src="{{ (openOrgKeys().has(org.okey) ? 'chevron-up' : 'chevron-down') | svgIcon }}" aria-hidden="true" />
                </ion-item>
                @if(openOrgKeys().has(org.okey)) {
                  @for(contact of contacts; track contact.person.okey) {
                    <ion-item class="item contact">
                      <ion-checkbox slot="start" class="row-check"
                        [attr.aria-label]="contact.person.firstName | fullName:contact.person.lastName"
                        [checked]="checkedKeys().has(contact.person.okey)"
                        (ionChange)="toggle(contact.person.okey, $any($event).detail.checked)" />
                      <ion-avatar slot="start">
                        <img okrImg src="{{ 'person.' + contact.person.okey | avatar:defaultIcon }}" alt="Avatar Logo" />
                      </ion-avatar>
                      <ion-label>
                        {{ contact.person.firstName | fullName:contact.person.lastName }}<okr-absence-icon [personKey]="contact.person.okey" />
                        <!-- data-driven: the function as typed, or the key of the relationship's type -->
                        @for(name of contact.functions; track name) { <p>{{ name | translate | async }}</p> }
                      </ion-label>
                    </ion-item>
                  }
                }
              }
            }
          </ion-list>
          <ion-infinite-scroll [disabled]="renderLimit() >= filteredOrgs().length" (ionInfinite)="onInfinite($event)">
            <ion-infinite-scroll-content />
          </ion-infinite-scroll>
        }
      } @else {
        @if(store.showCustomEntry()) {
          <ion-list lines="none">
            <ion-item class="item" color="light" (click)="selectCustom()">
              <ion-icon src="{{ 'edit' | svgIcon }}" slot="start" />
              <ion-label>
                <h3>„{{ store.customLabel() }}"</h3>
                <p>{{ store.customAs() === 'email' ? store.i18n.person_custom_email() : store.i18n.person_custom_use() }}</p>
              </ion-label>
            </ion-item>
          </ion-list>
        }
        @if(selectedPersonsCount() === 0 && !store.showCustomEntry()) {
          <okr-empty-list [message]="isGroupEmpty() ? store.i18n.person_group_empty() : store.i18n.person_empty()" />
        } @else {
          @for(person of renderedMemberSection(); track person.okey) {
            <ng-container *ngTemplateOutlet="row; context: { $implicit: person }" />
          }
          @if(store.showOtherDivider()) {
            <!-- the non-member remainder follows — say so, or these names look like members -->
            <ion-item-divider color="light">
              <ion-label>{{ store.accountsFirst() ? store.i18n.person_beyond_accounts() : store.i18n.person_beyond_members() }}</ion-label>
            </ion-item-divider>
          }
          @for(person of renderedOtherSection(); track person.okey) {
            <ng-container *ngTemplateOutlet="row; context: { $implicit: person }" />
          }
          <!-- rows are rendered page by page: thousands of ion-items at once froze the picker (bka) -->
          <ion-infinite-scroll [disabled]="renderLimit() >= selectedPersonsCount()" (ionInfinite)="onInfinite($event)">
            <ion-infinite-scroll-content />
          </ion-infinite-scroll>
        }
      }
    </ion-content>

    <ng-template #row let-person>
      <ion-list lines="none">
        @if(multiple()) {
          <ion-item class="item">
            <ion-checkbox slot="start" class="row-check"
              [attr.aria-label]="person.firstName | fullName:person.lastName"
              [checked]="checkedKeys().has(person.okey)"
              (ionChange)="toggle(person.okey, $any($event).detail.checked)" />
            <ion-avatar slot="start">
              <img okrImg src="{{ 'person.' + person.okey | avatar:defaultIcon }}" alt="Avatar Logo" />
            </ion-avatar>
            <ion-label>{{person.firstName | fullName:person.lastName}}<okr-absence-icon [personKey]="person.okey" /></ion-label>
          </ion-item>
        } @else {
          <ion-item class="item" (click)="select(person)">
            <ion-avatar slot="start">
              <img okrImg src="{{ 'person.' + person.okey | avatar:defaultIcon }}" alt="Avatar Logo" />
            </ion-avatar>
            <ion-label>{{person.firstName | fullName:person.lastName}}<okr-absence-icon [personKey]="person.okey" /></ion-label>
          </ion-item>
        }
      </ion-list>
    </ng-template>
  `
})
export class PersonSelectModal {
  protected readonly store = inject(PersonSelectStore);
  private readonly orgStore = inject(OrgSelectStore);
  private readonly modalController = inject(ModalController);

  // inputs
  public selectedTag = input.required<string>();
  public currentUser = input.required<UserModel>();
  public allowCustom = input<boolean>(false);
  /** Opt-in two-level lookup (members of the default org first). Off everywhere but trip/logbuch. */
  public membersFirst = input<boolean>(false);
  /** When set, persons holding an app account in THIS tenant come first — see PersonSelectStore. */
  public accountsFirst = input<string>('');
  /** okeys never offered, e.g. those already picked by the caller. */
  public excludeKeys = input<string[]>([]);
  /** Preselects a group: only its ACTIVE person members are listed. '' = all persons. */
  public groupKey = input<string>('');
  /** Multi-select with checkboxes, select-all and a confirm button; dismisses { kind: 'multi' }. */
  public multiple = input<boolean>(false);
  /** With `multiple`: a second segment lists the orgs; persons and orgs can be checked together. */
  public withOrgs = input<boolean>(false);
  /** the search accepts letters and spaces only (PersonSelectOptions.lettersOnly) */
  public lettersOnly = input<boolean>(false);
  /**
   * Shows the group selector above the list. Unset: shown in multi-select or when a group is
   * preselected, hidden otherwise — so existing single-select callers look unchanged.
   */
  public showGroupSelect = input<boolean | undefined>(undefined);
  /** What the custom row stands for (PersonSelectOptions.customAs): a name, or an email to invite. */
  public customAs = input<PersonCustomAs>('name');
  /** List the travel-journal guests created by email (PersonSelectOptions.includeJournalGuests). */
  public includeJournalGuests = input<boolean>(false);

  protected readonly hasOrgSegment = computed(() => this.multiple() && this.withOrgs());
  protected readonly segment = signal<PersonSelectSegment>('person');
  protected readonly headerTitle = computed(() => {
    if (this.hasOrgSegment()) return this.store.i18n.recipient_select();
    return this.multiple() ? this.store.i18n.person_select_multi() : this.store.i18n.person_select();
  });

  protected searchTerm = linkedSignal(() => this.store.searchTerm());
  protected memberSection = computed(() => this.store.memberSection() ?? []);
  protected otherSection = computed(() => this.store.otherSection() ?? []);
  protected selectedPersonsCount = computed(() => this.store.matchCount());

  /**
   * How many rows are in the DOM. Filtering runs over every person, but only this many rows are
   * rendered; the infinite scroll adds a page at a time. Reset whenever the matches change.
   */
  protected renderLimit = linkedSignal({
    source: () => [this.store.searchTerm(), this.store.selectedTag(), this.store.groupKey(), this.segment()],
    computation: () => PAGE_SIZE,
  });
  protected renderedMemberSection = computed(() => this.memberSection().slice(0, this.renderLimit()));
  protected renderedOtherSection = computed(() =>
    this.otherSection().slice(0, Math.max(0, this.renderLimit() - this.memberSection().length)));
  protected readonly filteredOrgs = computed(() => this.orgStore.filteredOrgs() ?? []);
  protected readonly renderedOrgs = computed(() => this.filteredOrgs().slice(0, this.renderLimit()));
  /** The persons who work for an org today, by org okey. A contact is checked under its person okey, so nobody counts twice. */
  protected readonly orgContacts = computed(() => this.hasOrgSegment()
    ? groupOrgContacts(this.orgStore.workrels(), this.store.persons(), this.store.appStore.tryGetCategory('workrel_type'))
    : new Map<string, OrgContact[]>());
  /** okeys of the orgs whose contacts are shown */
  protected readonly openOrgKeys = signal<Set<string>>(new Set());
  protected isLoading = computed(() => this.store.isLoading());

  protected groups = computed(() => this.store.appStore.allGroups() ?? []);
  protected isGroupSelectVisible = computed(() => this.showGroupSelect() ?? (this.multiple() || this.groupKey().length > 0));
  /** A group is chosen, but it has no active member (before search/tag narrowing). */
  protected isGroupEmpty = computed(() => this.store.groupKey().length > 0 && this.store.scopedPersons().length === 0);

  // multi-select: the checks survive a change of search term, group or segment, so several groups (and orgs) can be
  // combined. A person is held by its okey, an org by `org.<okey>`.
  protected checkedKeys = signal<Set<string>>(new Set());
  protected checkedCount = computed(() => this.checkedKeys().size);
  protected readonly confirmationI18n = computed(() => ({
    save: `${this.store.i18n.person_confirm()} (${this.checkedCount()})`,
    cancel: this.store.i18n.person_clear(),
  } as ChangeConfirmationI18n));
  /** The keys «Alle auswählen» acts on: the shown segment as currently filtered. */
  protected visibleKeys = computed(() => this.segment() === 'org'
    ? this.filteredOrgs().map(org => this.orgKey(org))
    : [...this.memberSection(), ...this.otherSection()].map(person => person.okey));
  protected isAllSelected = computed(() => {
    const visible = this.visibleKeys();
    const keys = this.checkedKeys();
    return visible.length > 0 && visible.every(key => keys.has(key));
  });
  protected isIndeterminate = computed(() => {
    const visible = this.visibleKeys();
    const keys = this.checkedKeys();
    const checked = visible.filter(key => keys.has(key)).length;
    return checked > 0 && checked < visible.length;
  });

  protected defaultIcon = this.store.appStore.getCategoryIcon('model_type', PersonModelName);
  protected orgDefaultIcon = this.store.appStore.getCategoryIcon('model_type', OrgModelName);

  constructor() {
    effect(() => {
      this.store.setSelectedTag(this.selectedTag());
      this.orgStore.setSelectedTag(this.selectedTag());
    });
    effect(() => {
      // only once the orgs are looked at; most Versands go to persons and never need the relationships
      if (this.hasOrgSegment() && this.segment() === 'org') this.orgStore.setWithContacts(true);
    });
    effect(() => {
      this.store.setCurrentUser(this.currentUser());
    });
    effect(() => {
      this.store.setAllowCustom(this.allowCustom());
    });
    effect(() => {
      this.store.setMembersFirst(this.membersFirst());
    });
    effect(() => {
      this.store.setAccountsFirst(this.accountsFirst());
    });
    effect(() => {
      this.store.setExcludeKeys(this.excludeKeys());
    });
    effect(() => {
      this.store.setGroupKey(this.groupKey());
    });
    effect(() => {
      this.store.setMultiple(this.multiple());
    });
    effect(() => {
      this.store.setCustomAs(this.customAs());
    });
    effect(() => {
      this.store.setIncludeJournalGuests(this.includeJournalGuests());
    });
  }

  protected onSearchTermChange(searchTerm: string): void {
    this.store.setSearchTerm(searchTerm);
    this.orgStore.setSearchTerm(searchTerm);
  }

  protected async onInfinite(event: Event): Promise<void> {
    this.renderLimit.update(limit => limit + PAGE_SIZE);
    await (event.target as HTMLIonInfiniteScrollElement).complete();
  }

  protected onGroupChange(groupKey: string | null | undefined): void {
    this.store.setGroupKey(groupKey ?? '');
  }

  protected orgKey(org: OrgModel): string {
    return orgRecipientKey(org.okey);
  }

  protected toggleContacts(orgKey: string): void {
    this.openOrgKeys.update(keys => {
      const updated = new Set(keys);
      if (!updated.delete(orgKey)) updated.add(orgKey);
      return updated;
    });
  }

  /** «3», or «1/3» once a contact is checked, so that a check stays visible while the contacts are closed. */
  protected contactCount(contacts: OrgContact[]): string {
    const checked = contacts.filter(contact => this.checkedKeys().has(contact.person.okey)).length;
    return checked > 0 ? `${checked}/${contacts.length}` : `${contacts.length}`;
  }

  protected toggle(key: string, checked: boolean): void {
    this.checkedKeys.update(keys => {
      const updated = new Set(keys);
      if (checked) updated.add(key); else updated.delete(key);
      return updated;
    });
  }

  protected toggleAll(checked: boolean): void {
    // ionChange also fires when [checked] is re-bound; only act on a real change of the visible set
    if (checked === this.isAllSelected()) return;
    this.checkedKeys.update(keys => {
      const updated = new Set(keys);
      for (const key of this.visibleKeys()) {
        if (checked) updated.add(key); else updated.delete(key);
      }
      return updated;
    });
  }

  protected clearChecks(): void {
    this.checkedKeys.set(new Set());
  }

  public confirmMulti(): Promise<boolean> {
    const keys = this.checkedKeys();
    // every eligible person, not just the visible ones: a check made under another group or search counts too
    const persons = this.store.persons().filter(p => keys.has(p.okey));
    const orgs = this.hasOrgSegment() ? { orgs: (this.orgStore.orgs() ?? []).filter(org => keys.has(this.orgKey(org))) } : {};
    return dismissOverlay(this.modalController, { kind: 'multi', persons, ...orgs } satisfies PersonSelectResult, 'confirm');
  }

  public select(person: PersonModel): Promise<boolean> {
    return dismissOverlay(this.modalController, { kind: 'predefined', person } satisfies PersonSelectResult, 'confirm');
  }

  public selectCustom(): Promise<boolean> {
    return dismissOverlay(this.modalController, { kind: 'custom', label: this.store.customLabel() } satisfies PersonSelectResult, 'confirm');
  }
}
