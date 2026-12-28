import { Signal } from '@angular/core';

const PFX = '@shared/feature.';

export const SHARED_FEATURE_I18N_KEYS = {
  calendar_select: PFX + 'calendar.select',
  calendar_empty:  PFX + 'calendar.empty',
  calendar_personal: PFX + 'calendar.personal',

  group_select: PFX + 'group.select',
  group_empty:  PFX + 'group.empty',

  org_select: PFX + 'org.select',
  org_empty:  PFX + 'org.empty',

  person_select: PFX + 'person.select',
  person_empty:  PFX + 'person.empty',
  person_custom_use: PFX + 'person.custom_use',
  person_custom_email: PFX + 'person.custom_email',
  person_beyond_members: PFX + 'person.beyond_members',
  person_beyond_accounts: PFX + 'person.beyond_accounts',
  person_select_multi: PFX + 'person.select_multi',
  person_group: PFX + 'person.group',
  person_group_all: PFX + 'person.group_all',
  person_group_empty: PFX + 'person.group_empty',
  person_select_all: PFX + 'person.select_all',
  person_confirm: PFX + 'person.confirm',
  person_clear: PFX + 'person.clear',
  person_label: '@select.label',

  recipient_select: PFX + 'recipient.select',
  recipient_contacts: PFX + 'recipient.contacts',

  resource_select: PFX + 'resource.select',
  resource_empty:  PFX + 'resource.empty',
  resource_custom_use: PFX + 'resource.custom_use',

  responsibility_select: PFX + 'responsibility.select',
  responsibility_empty:  PFX + 'responsibility.empty',

  location_select:        PFX + 'location.select',
  location_empty:         PFX + 'location.empty',
  location_custom_use:    PFX + 'location.custom_use',
  location_shared:        PFX + 'location.shared',
  location_current:       PFX + 'location.current',
  location_current_error: PFX + 'location.current_error',
  location_segment_list:  PFX + 'location.segment.list',
  location_segment_map:   PFX + 'location.segment.map',
  location_map_select:    PFX + 'location.map.select',
  location_map_copy_w3w:  PFX + 'location.map.copy_w3w',
  location_map_copied:    PFX + 'location.map.copied',

  segment_person: PFX + 'segment.person',
  segment_org:    PFX + 'segment.org',
  segment_group:  PFX + 'segment.group',
  multi_select:   '@select.label',

} satisfies Record<string, string>;
export type SharedFeatureI18n = { [K in keyof typeof SHARED_FEATURE_I18N_KEYS]: Signal<string> };

