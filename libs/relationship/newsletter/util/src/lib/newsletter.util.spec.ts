import { describe, expect, it } from 'vitest';
import { AVATAR_INFO_SHAPE, AvatarInfo, GroupModel, NewsletterSubscriptionModel, UserModel } from '@okr/shared-models';

import { partitionNewsletters, withAdminKeys, activeSubscribers, canSeeSubscribers, isActiveSubscription, mayPostNewsletter, newsletterGroups, parseMailchimpCsv } from './newsletter.util';

function sub(fields: Partial<NewsletterSubscriptionModel> = {}): NewsletterSubscriptionModel {
  return { ...new NewsletterSubscriptionModel('scs'), okey: 's1', personKey: 'p1', personName: 'Anna Muster', groupKey: 'n1', dateOfEntry: '20260101', ...fields };
}
function group(fields: Partial<GroupModel> = {}): GroupModel {
  return { ...new GroupModel('scs'), okey: 'n1', kind: 'newsletter', ...fields } as GroupModel;
}
function user(roles: object = {}, personKey = 'p9'): UserModel {
  return { ...new UserModel('scs'), personKey, roles } as UserModel;
}
const adminAvatar = (key: string): AvatarInfo => ({ ...AVATAR_INFO_SHAPE, key, modelType: 'person' });

describe('isActiveSubscription', () => {
  it('is active while dateOfExit is empty', () => {
    expect(isActiveSubscription(sub())).toBe(true);
  });
  it('is ended by any exit date, past or future (like the server)', () => {
    expect(isActiveSubscription(sub({ dateOfExit: '20261001' }))).toBe(false);
    expect(isActiveSubscription(sub({ dateOfExit: '20991231' }))).toBe(false);
  });
  it('is never active when archived', () => {
    expect(isActiveSubscription(sub({ isArchived: true }))).toBe(false);
  });
  it('reads a missing dateOfExit as still subscribed', () => {
    expect(isActiveSubscription(sub({ dateOfExit: undefined as unknown as string }))).toBe(true);
  });
});

describe('activeSubscribers', () => {
  it('keeps the active ones, sorted by name', () => {
    const list = [
      sub({ okey: 'a', personName: 'Zora Zett' }),
      sub({ okey: 'b', personName: 'Anna Alt', dateOfExit: '20260301' }),
      sub({ okey: 'c', personName: 'Beat Berg' }),
    ];
    expect(activeSubscribers(list).map(s => s.okey)).toEqual(['c', 'a']);
  });
});

describe('newsletterGroups', () => {
  it('keeps the live newsletter groups only', () => {
    const groups = [
      group({ okey: 'n1' }),
      group({ okey: 'n2', isArchived: true }),
      group({ okey: 'g1', kind: 'group' }),
      group({ okey: 'g2', kind: undefined as unknown as GroupModel['kind'] }),
      group({ okey: 'p1', kind: 'pinboard' }),
    ];
    expect(newsletterGroups(groups).map(g => g.okey)).toEqual(['n1']);
  });
});

describe('canSeeSubscribers', () => {
  it('lets member admins, privileged users and admins see them', () => {
    expect(canSeeSubscribers(group(), user({ memberAdmin: true }))).toBe(true);
    expect(canSeeSubscribers(group(), user({ privileged: true }))).toBe(true);
    expect(canSeeSubscribers(group(), user({ admin: true }))).toBe(true);
  });
  it('lets an admin of the newsletter see them', () => {
    expect(canSeeSubscribers(group({ admins: [adminAvatar('p9')] }), user({ registered: true }))).toBe(true);
  });
  it('keeps a plain member out', () => {
    expect(canSeeSubscribers(group({ admins: [adminAvatar('p1')] }), user({ registered: true }))).toBe(false);
  });
  it('keeps everybody out without a user or a group', () => {
    expect(canSeeSubscribers(group(), undefined)).toBe(false);
    expect(canSeeSubscribers(undefined, user({ admin: true }))).toBe(false);
  });
});

describe('mayPostNewsletter', () => {
  it('lets the elevated roles send letters', () => {
    expect(mayPostNewsletter(user({ memberAdmin: true }))).toBe(true);
    expect(mayPostNewsletter(user({ privileged: true }))).toBe(true);
    expect(mayPostNewsletter(user({ admin: true }))).toBe(true);
  });
  it('keeps a newsletter admin without such a role from sending letters', () => {
    expect(mayPostNewsletter(user({ registered: true }))).toBe(false);
    expect(mayPostNewsletter(undefined)).toBe(false);
  });
});

describe('parseMailchimpCsv', () => {
  const HEAD = 'Email Address,First Name,Last Name,MEMBER_RATING,OPTIN_TIME,CONFIRM_TIME';
  it('reads the five columns and ignores the others', () => {
    const rows = parseMailchimpCsv(`${HEAD}\nanna@x.ch,Anna,Muster,2,2020-03-14 15:00:00,2020-03-14 15:09:26`);
    expect(rows).toEqual([{ email: 'anna@x.ch', firstName: 'Anna', lastName: 'Muster', optinAt: '2020-03-14 15:00:00', confirmAt: '2020-03-14 15:09:26' }]);
  });
  it('handles a BOM, CRLF and a trailing newline', () => {
    const rows = parseMailchimpCsv(`\uFEFF${HEAD}\r\na@x.ch,A,B,1,,\r\nc@x.ch,C,D,1,,\r\n`);
    expect(rows.map((r) => r.email)).toEqual(['a@x.ch', 'c@x.ch']);
  });
  it('handles quoted commas, escaped quotes and line breaks in a field', () => {
    const rows = parseMailchimpCsv(`${HEAD}\n"a@x.ch","Müller, Anna","O""Neil",1,,\n"b@x.ch","Li\nsa",K,1,,`);
    expect(rows[0].firstName).toBe('Müller, Anna');
    expect(rows[0].lastName).toBe('O"Neil');
    expect(rows[1].firstName).toBe('Li\nsa');
  });
  it('matches headers case-insensitively and in any order', () => {
    const rows = parseMailchimpCsv('confirm_time,LAST NAME,email address\n2021-01-02 00:00:00,B,a@x.ch');
    expect(rows).toEqual([{ email: 'a@x.ch', firstName: '', lastName: 'B', optinAt: '', confirmAt: '2021-01-02 00:00:00' }]);
  });
  it('skips rows without an email and returns nothing without an email column', () => {
    expect(parseMailchimpCsv(`${HEAD}\n,A,B,1,,\nc@x.ch,C,D,1,,`).map((r) => r.email)).toEqual(['c@x.ch']);
    expect(parseMailchimpCsv('Name\nAnna')).toEqual([]);
    expect(parseMailchimpCsv('')).toEqual([]);
  });
});

describe('withAdminKeys', () => {
  it('unions adminKeys with the keys of the legacy admins list', () => {
    const nl = group({ adminKeys: ['a'], admins: [adminAvatar('b'), adminAvatar('a')] });
    expect(withAdminKeys(nl).adminKeys.sort()).toEqual(['a', 'b']);
  });
  it('drops empty keys, so a viewer without a person never matches', () => {
    const nl = group({ adminKeys: ['', 'a'], admins: [adminAvatar(''), adminAvatar('b')] });
    expect(withAdminKeys(nl).adminKeys.sort()).toEqual(['a', 'b']);
  });
  it('copes with a legacy doc that has only admins', () => {
    const nl = { ...group({ admins: [adminAvatar('b')] }), adminKeys: undefined } as unknown as GroupModel;
    expect(withAdminKeys(nl).adminKeys).toEqual(['b']);
  });
});

describe('partitionNewsletters', () => {
  const viewer = { personKey: 'p1', roles: {}, tenantId: 'scs' };
  const nl = (okey: string, f: Partial<GroupModel> = {}): GroupModel => group({ okey, tenants: ['scs'], ...f });
  const none = new Map<string, GroupModel>();

  it('splits visible newsletters into subscribed and available', () => {
    const all = [nl('a'), nl('b')];
    const subs = [sub({ groupKey: 'a', personKey: 'p1' })];
    const r = partitionNewsletters(all, subs, viewer, none);
    expect(r.subscribed.map((g) => g.okey)).toEqual(['a']);
    expect(r.available.map((g) => g.okey)).toEqual(['b']);
  });
  it('ignores ended subscriptions and those of other persons', () => {
    const all = [nl('a'), nl('b')];
    const subs = [sub({ groupKey: 'a', dateOfExit: '20260102' }), sub({ groupKey: 'b', personKey: 'other' })];
    const r = partitionNewsletters(all, subs, viewer, none);
    expect(r.subscribed).toEqual([]);
    expect(r.available.map((g) => g.okey)).toEqual(['a', 'b']);
  });
  it('hides group-scoped newsletters from non-members and archived ones', () => {
    const parent = { ...new GroupModel('scs'), okey: 'g1', memberKeys: ['p2'] } as GroupModel;
    const all = [nl('a', { newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1' }), nl('b', { isArchived: true })];
    const r = partitionNewsletters(all, [], viewer, new Map([['g1', parent]]));
    expect(r.available).toEqual([]);
    const member = partitionNewsletters(all, [], { ...viewer, personKey: 'p2' }, new Map([['g1', parent]]));
    expect(member.available.map((g) => g.okey)).toEqual(['a']);
  });
  it('managed overlaps: legacy admins, parent-group admins and manager roles', () => {
    const parent = { ...new GroupModel('scs'), okey: 'g1', memberKeys: ['p1'], adminKeys: ['p1'] } as GroupModel;
    const all = [
      nl('legacy', { admins: [adminAvatar('p1')], adminKeys: undefined as unknown as string[] }),
      nl('child', { newsletterScope: 'group', parentModelType: 'group', parentKey: 'g1' }),
      nl('other'),
    ];
    const r = partitionNewsletters(all, [], viewer, new Map([['g1', parent]]));
    expect(r.managed.map((g) => g.okey)).toEqual(['legacy', 'child']);
    const admin = partitionNewsletters(all, [], { ...viewer, roles: { memberAdmin: true } as never }, none);
    expect(admin.managed.map((g) => g.okey)).toEqual(['legacy', 'child', 'other']);
  });
  it('sorts each list by name', () => {
    const r = partitionNewsletters([nl('a', { name: 'Zeta' }), nl('b', { name: 'Alpha' })], [], viewer, none);
    expect(r.available.map((g) => g.name)).toEqual(['Alpha', 'Zeta']);
  });
});
