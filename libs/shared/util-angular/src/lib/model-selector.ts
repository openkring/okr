import { InjectionToken } from '@angular/core';

import { AvatarInfo, GroupModel, LocationModel, OrgModel, PersonModel, ResponsibilityModel } from '@okr/shared-models';

/**
 * Narrows who the person picker offers. Both are opt-in: without them the picker behaves as before.
 */
export type PersonSelectOptions = {
  /**
   * Tenant id: two-level lookup — persons holding an app account in THAT tenant first, everybody
   * else below a divider (the invite path). A tenant rather than a boolean because an account
   * belongs to exactly one tenant.
   */
  accountsFirst?: string;
  /** okeys never offered, e.g. those the caller has already picked. */
  excludeKeys?: string[];
  /** okey of a group to preselect: only ACTIVE person members of that group are listed. */
  groupKey?: string;
  /**
   * Show the group selector above the list. Unset: shown for a multi-select or a preselected
   * group, hidden for a plain single-select (the picker looks as before).
   */
  showGroupSelect?: boolean;
  /** The search accepts letters and spaces only (the kiosk crew picker: no digits, no emoji). */
  lettersOnly?: boolean;
  /** The search term is spoken (Header.voice); the caller has already started VoiceSearchService in its tap. */
  voice?: boolean;
  /**
   * What the custom row (`allowCustom`) stands for: a typed name (default) or an email to invite — then the row
   * is offered only for a term shaped like an address and reads «„{email}" per E-Mail einladen» (spec 1.232 §5.7).
   */
  customAs?: 'name' | 'email';
  /**
   * List the persons created for a travel-journal guest invited by email (tag `JOURNAL_GUEST_TAG`). Default
   * false: every ordinary picker hides them; the journal's guest picker shows them.
   */
  includeJournalGuests?: boolean;
};

/** What the location picker hands back (mirrors `LocationSelectResult` in `@okr/shared-feature`). */
export type LocationPick =
  | { kind: 'predefined'; location: LocationModel }
  | { kind: 'custom'; label: string }
  | { kind: 'current'; latitude: number; longitude: number };

/**
 * The model pickers a ui-layer form may open. The pickers themselves are feature-layer modals
 * (`ModelSelectService` in `@okr/shared-feature`); ui libs must not import them directly
 * (module boundary), so they ask for this contract instead.
 * Every app binds it once via `provideModelSelector()` from `@okr/shared-feature`.
 */
export interface ModelSelector {
  selectPerson(selectedTag?: string, options?: PersonSelectOptions): Promise<PersonModel | undefined>;
  /** Multi-select person picker (checkboxes, select-all, group filter); undefined when cancelled. */
  selectPersons(selectedTag?: string, options?: PersonSelectOptions): Promise<PersonModel[] | undefined>;
  selectPersonAvatar(selectedTag?: string, label?: string, allowCustom?: boolean, membersFirst?: boolean, options?: PersonSelectOptions): Promise<AvatarInfo | undefined>;
  selectLocation(type?: string, showMap?: boolean, allowCustom?: boolean, allowCurrent?: boolean): Promise<LocationPick | undefined>;
  selectOrg(selectedTag?: string): Promise<OrgModel | undefined>;
  selectGroup(selectedTag?: string): Promise<GroupModel | undefined>;
  selectResponsibility(): Promise<ResponsibilityModel | undefined>;
}

export const MODEL_SELECTOR = new InjectionToken<ModelSelector>('ModelSelector');
