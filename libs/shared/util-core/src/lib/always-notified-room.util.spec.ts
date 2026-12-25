import { describe, expect, it } from 'vitest';

import { isAlwaysNotifiedRoomAlias } from './always-notified-room.util';

describe('isAlwaysNotifiedRoomAlias', () => {
  it('knows the shared support and Notfall rooms, with and without the tenant in the key', () => {
    for (const alias of ['group_scs_support', 'group_support', 'support', 'group_scs_notfall', 'group_notfall', 'notfall']) {
      expect(isAlwaysNotifiedRoomAlias(alias, 'scs'), alias).toBe(true);
    }
  });

  it('knows the private rooms between one person and the group', () => {
    for (const alias of ['ask_scs_support_p1', 'ask_support_p1', 'ask_scs_notfall_p1', 'ask_notfall_kaiser']) {
      expect(isAlwaysNotifiedRoomAlias(alias, 'scs'), alias).toBe(true);
    }
  });

  it('leaves every other room to the member', () => {
    for (const alias of ['', 'group_scs_vorstand', 'ask_scs_vorstand_p1', 'group_scs_supporters', 'group_kring_support', 'ask_kring_support_p1', 'notes_scs_support']) {
      expect(isAlwaysNotifiedRoomAlias(alias, 'scs'), alias).toBe(false);
    }
  });

  it('matches only the keys without a tenant when the tenant is unknown', () => {
    expect(isAlwaysNotifiedRoomAlias('ask_support_p1', '')).toBe(true);
    expect(isAlwaysNotifiedRoomAlias('group_scs_support', '')).toBe(false);
  });
});
