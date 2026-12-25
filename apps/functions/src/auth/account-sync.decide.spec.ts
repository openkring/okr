import { defaultNotifications, DeliveryChannel } from '@okr/shared-models';
import { describe, expect, it } from 'vitest';
import { decideAccountAction, MembershipDoc, relLogAbbrs, shiftDaysBack, userDefaultsFrom } from './account-sync.decide';

const TENANT = 'scs';
const TODAY = '20260812';

/** An active person↔default-org membership. */
function active(overrides: Partial<MembershipDoc> = {}): MembershipDoc {
  return {
    memberKey: 'p1',
    memberModelType: 'person',
    orgKey: TENANT,
    orgModelType: 'org',
    dateOfExit: '99991231',
    isArchived: false,
    ...overrides,
  };
}

describe('decideAccountAction', () => {
  it('opens when a membership is created active', () => {
    expect(decideAccountAction(undefined, active(), TENANT, TODAY)).toBe('open');
  });

  it('closes when the membership document is deleted', () => {
    expect(decideAccountAction(active(), undefined, TENANT, TODAY)).toBe('close');
  });

  it('closes when a past exit date is set', () => {
    expect(decideAccountAction(active(), active({ dateOfExit: '20260801' }), TENANT, TODAY)).toBe('close');
  });

  it('does NOT close on a future exit date', () => {
    expect(decideAccountAction(active(), active({ dateOfExit: '20261231' }), TENANT, TODAY)).toBe('none');
  });

  it('closes when the membership is archived', () => {
    expect(decideAccountAction(active(), active({ isArchived: true }), TENANT, TODAY)).toBe('close');
  });

  it('reopens when an archived membership is un-archived', () => {
    expect(decideAccountAction(active({ isArchived: true }), active(), TENANT, TODAY)).toBe('open');
  });

  it('ignores group memberships', () => {
    const g = active({ orgModelType: 'group', orgKey: 'rowing' });
    expect(decideAccountAction(undefined, g, TENANT, TODAY)).toBe('none');
  });

  it('ignores a non-default org', () => {
    const other = active({ orgKey: 'someOtherOrg' });
    expect(decideAccountAction(undefined, other, TENANT, TODAY)).toBe('none');
  });

  it('ignores org and group members', () => {
    expect(decideAccountAction(undefined, active({ memberModelType: 'org' }), TENANT, TODAY)).toBe('none');
    expect(decideAccountAction(undefined, active({ memberModelType: 'group' }), TENANT, TODAY)).toBe('none');
  });

  it('is none for an unrelated field update', () => {
    expect(decideAccountAction(active(), active({ memberKey: 'p1' }), TENANT, TODAY)).toBe('none');
  });

  it('is none when the membership is superseded by a category change', () => {
    const superseded = active({ dateOfExit: '20260811', relIsLast: false });
    expect(decideAccountAction(active(), superseded, TENANT, TODAY)).toBe('none');
  });

  it('still closes a real exit (relIsLast stays true)', () => {
    const ended = active({ dateOfExit: '20260811', relIsLast: true });
    expect(decideAccountAction(active(), ended, TENANT, TODAY)).toBe('close');
  });

  it('is none when both sides are inactive', () => {
    const ended = active({ dateOfExit: '20250101' });
    expect(decideAccountAction(ended, ended, TENANT, TODAY)).toBe('none');
  });
});

describe('relLogAbbrs', () => {
  it('reads the whole history, oldest first', () => {
    expect(relLogAbbrs({ ...active(), relLog: '20190101:A,20260814:P' })).toEqual(['A', 'P']);
  });

  it('a single entry means an entry, not a category change', () => {
    expect(relLogAbbrs({ ...active(), relLog: '20260814:A1' })).toEqual(['A1']);
  });

  it('tolerates a missing or malformed relLog', () => {
    expect(relLogAbbrs(active())).toEqual([]);
    expect(relLogAbbrs({ ...active(), relLog: '20260814' })).toEqual([]);
  });
});

describe('shiftDaysBack', () => {
  it('stays inside the month', () => {
    expect(shiftDaysBack('20260812', 7)).toBe('20260805');
  });

  it('crosses a month boundary', () => {
    expect(shiftDaysBack('20260803', 7)).toBe('20260727');
  });

  it('crosses a year boundary', () => {
    expect(shiftDaysBack('20260102', 7)).toBe('20251226');
  });

  it('handles a leap day', () => {
    expect(shiftDaysBack('20280301', 1)).toBe('20280229');
  });

  it('pads single-digit months and days', () => {
    expect(shiftDaysBack('20260908', 7)).toBe('20260901');
  });
});

describe('userDefaultsFrom', () => {
  /** what a config that presets nothing about notifications gives: the general default, old and new in step */
  const general = {
    notifications: defaultNotifications(),
    newsDelivery: [DeliveryChannel.Email, DeliveryChannel.Chat],
    invoiceDelivery: [DeliveryChannel.Email, DeliveryChannel.Chat],
  };

  it('gives nothing for a missing config', () => {
    expect(userDefaultsFrom(undefined)).toEqual({});
  });

  it('gives the general notification default for an empty config', () => {
    expect(userDefaultsFrom({})).toEqual(general);
  });

  it('keeps a number that is a value of its enum', () => {
    expect(userDefaultsFrom({ avatarUsage: 0, nameDisplay: 3, personSortCriteria: 4 })).toEqual({ ...general, avatarUsage: 0, nameDisplay: 3, personSortCriteria: 4 });
  });

  it('drops a number outside the enum, a fraction, a string, null and NaN', () => {
    expect(userDefaultsFrom({ avatarUsage: 4, nameDisplay: -1, personSortCriteria: 5 })).toEqual(general);
    expect(userDefaultsFrom({ avatarUsage: 1.5, nameDisplay: '1', personSortCriteria: null })).toEqual(general);
    expect(userDefaultsFrom({ avatarUsage: NaN, nameDisplay: Infinity })).toEqual(general);
  });

  it('never offers «no name at all» as a default: the user settings do not either', () => {
    expect(userDefaultsFrom({ nameDisplay: 4 })).toEqual(general);
  });

  it('keeps a source the tenant switched off (spec 1.241)', () => {
    expect(userDefaultsFrom({ notifications: { invitation: [] } }).notifications?.invitation).toEqual([]);
  });

  it('maps the old fields of a config that is not migrated yet', () => {
    const result = userDefaultsFrom({ newsDelivery: ['email'], invoiceDelivery: ['post', 'chat'] });
    expect(result.notifications?.news).toEqual(['email']);
    expect(result.notifications?.invoice).toEqual(['post', 'chat']);
    expect(result.newsDelivery).toEqual(['email']);
    expect(result.invoiceDelivery).toEqual(['post', 'chat']);
  });

  it('maps the legacy number of eight live tenants', () => {
    const result = userDefaultsFrom({ newsDelivery: 0, invoiceDelivery: 1 });
    expect(result.newsDelivery).toEqual(['post']);
    expect(result.invoiceDelivery).toEqual(['email']);
  });

  it('writes the old fields from the new settings, so both agree', () => {
    const result = userDefaultsFrom({ notifications: { news: ['chat'] }, newsDelivery: ['email'] });
    expect(result.newsDelivery).toEqual(['chat']);
  });

  it('leaves the old newsDelivery to the class default when news is off: it cannot say «off»', () => {
    const result = userDefaultsFrom({ notifications: { news: [] }, newsDelivery: ['email'] });
    expect(result.notifications?.news).toEqual([]);
    expect(result).not.toHaveProperty('newsDelivery');
  });

  it('copies the lists: neither the config nor the other field is shared', () => {
    const config = { notifications: { news: ['email'] } };
    const result = userDefaultsFrom(config);
    result.newsDelivery?.push(DeliveryChannel.Chat);
    expect(result.notifications?.news).toEqual(['email']);
    expect(config.notifications.news).toEqual(['email']);
  });

  it('ignores every other property of the config, the privacy flags first', () => {
    const result = userDefaultsFrom({ usageEmail: 2, usageName: 2, roles: { admin: true }, avatarUsage: 2 });
    expect(result).toEqual({ ...general, avatarUsage: 2 });
  });
});
