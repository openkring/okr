import { describe, expect, it } from 'vitest';

import type { NotificationPrefs } from '@okr/shared-util-core';

import { accountTakesPush, androidDisplay, appleDisplay, badgePartFor, buildPushData, classifySendResults, buildTokenMessage, nativeChannelFor, platformOf, selectUserDocs, withAppName, type PushPayload, type UserAccount } from './push';

describe('buildPushData', () => {
  const base = { type: 'calevent', title: 'Training', body: 'Faellt aus', url: '/calevent/e1', tenantId: 'scs', source: 'event' as const };

  it('carries the routing fields', () => {
    expect(buildPushData(base)).toEqual({
      type: 'calevent', title: 'Training', body: 'Faellt aus', url: '/calevent/e1', tenantId: 'scs',
    });
  });

  it('OMITS every badge field when the sender passes none — no sender knows the total', () => {
    const data = buildPushData(base);
    expect(data['badgeTasks']).toBeUndefined();
    expect(data['badgeAdd']).toBeUndefined();
    expect(data['badgeId']).toBeUndefined();
    expect(data['badgeCount']).toBeUndefined();
  });

  it('writes the task part as a string, including 0', () => {
    expect(buildPushData({ ...base, badgeTasks: 3 })['badgeTasks']).toBe('3');
    expect(buildPushData({ ...base, badgeTasks: 0 })['badgeTasks']).toBe('0');
  });

  it('writes badgeAdd only together with its de-duplication id', () => {
    expect(buildPushData({ ...base, badgeAdd: 'invitation', badgeId: 'inv-1' })).toMatchObject({
      badgeAdd: 'invitation', badgeId: 'inv-1',
    });
    expect(buildPushData({ ...base, badgeAdd: 'invitation' })['badgeAdd']).toBeUndefined();
  });

  it('carries channelId so several pushes about one event collapse into one banner', () => {
    expect(buildPushData({ ...base, channelId: 'calevent.e1' })['channelId']).toBe('calevent.e1');
  });

  it('omits channelId when empty rather than sending a blank tag', () => {
    expect(buildPushData({ ...base, channelId: '' })['channelId']).toBeUndefined();
  });
});

describe('selectUserDocs', () => {
  // Barbara (2026-09-15): one person, an scs account and a kwa account. `limit(1)` returned
  // whichever doc id sorted first — the kwa one — so every scs push went to the kwa app.
  const scs = { uid: 'cU69', tenants: ['scs'], isArchived: false };
  const kwa = { uid: 'CPhf', tenants: ['kwa'], isArchived: false };

  it('keeps only the account of the tenant the push is about', () => {
    expect(selectUserDocs([kwa, scs], 'scs')).toEqual([scs]);
  });

  it('returns NO account when the person has none in that tenant — never a foreign app', () => {
    expect(selectUserDocs([kwa], 'scs')).toEqual([]);
  });

  it('drops archived accounts', () => {
    expect(selectUserDocs([{ ...scs, isArchived: true }], 'scs')).toEqual([]);
  });

  it('tolerates a legacy account without a tenants array', () => {
    expect(selectUserDocs([{ uid: 'x', tenants: undefined, isArchived: false }], 'scs')).toEqual([]);
  });
});

describe('withAppName', () => {
  it('prefixes the title with the app name so a multi-club member sees the source', () => {
    expect(withAppName('Seeclub Stäfa', 'Breitensport')).toBe('Seeclub Stäfa · Breitensport');
  });

  it('leaves the title alone when the app name is unknown', () => {
    expect(withAppName('', 'Breitensport')).toBe('Breitensport');
  });

  it('does not double the prefix when the title already starts with it', () => {
    expect(withAppName('Seeclub Stäfa', 'Seeclub Stäfa · Breitensport')).toBe('Seeclub Stäfa · Breitensport');
  });
});

describe('buildPushData tenant', () => {
  it('carries tenantId so the service worker can refuse a foreign tenant push', () => {
    const data = buildPushData({ type: 'calevent', title: 't', body: 'b', url: '/x', tenantId: 'scs', source: 'event' });
    expect(data['tenantId']).toBe('scs');
  });
});

// Native Android (Capacitor) shows NOTHING for a data-only message — there is no service worker.
// The `android` block applies only to native Android app instances; web tokens ignore it.
describe('androidDisplay', () => {
  it('gives native Android a visible notification with title and body', () => {
    expect(androidDisplay('Seeclub Stäfa · Training', 'Fällt aus', 'high')).toEqual({
      priority: 'high',
      notification: { title: 'Seeclub Stäfa · Training', body: 'Fällt aus', channelId: 'okr_default' },
    });
  });

  it('passes a collapse tag so several pushes about one thing replace each other', () => {
    expect(androidDisplay('t', 'b', 'normal', 'calevent.e1').notification).toEqual({ title: 't', body: 'b', channelId: 'okr_default', tag: 'calevent.e1' });
  });

  it('omits an empty tag rather than sending a blank one', () => {
    expect(androidDisplay('t', 'b', 'normal', '').notification).toEqual({ title: 't', body: 'b', channelId: 'okr_default' });
  });
});

// Native iOS shows NOTHING for a background push (apns-push-type background, content-available) —
// TestFlight build 4: only an alert push produced a banner and the icon badge (spec 1.10 Phase 3).
describe('appleDisplay', () => {
  it('sends a visible alert with title, body and sound', () => {
    expect(appleDisplay('Seeclub Stäfa · Training', 'Fällt aus')).toEqual({
      headers: { 'apns-priority': '10', 'apns-push-type': 'alert' },
      payload: { aps: { alert: { title: 'Seeclub Stäfa · Training', body: 'Fällt aus' }, sound: 'default' } },
    });
  });

  it('adds the badge only when the sender knows its part', () => {
    expect(appleDisplay('t', 'b', 3).payload?.aps).toMatchObject({ badge: 3 });
    expect(appleDisplay('t', 'b', 0).payload?.aps).toMatchObject({ badge: 0 });
    expect(appleDisplay('t', 'b').payload?.aps).not.toHaveProperty('badge');
  });

  // An alert combined with content-available is undefined per Apple (see the chat push).
  it('never marks the alert as a background push', () => {
    expect(appleDisplay('t', 'b', 1).payload?.aps).not.toHaveProperty('content-available');
  });
});

describe('buildTokenMessage / nativeChannelFor (1.127 B1)', () => {
  const data = { type: 'chat', tenantId: 'scs', title: 'T', body: 'B', url: '/x' };
  const entry = { token: 'tok', uid: 'u', docId: 'd' };

  it('buildTokenMessage gives an android token its kind channel', () => {
    const m = buildTokenMessage({ ...entry, platform: 'android' }, data, 4, { priority: 'normal' });
    expect(m.android?.notification?.channelId).toBe('okr_chat');
    expect(m.android?.notification?.notificationCount).toBe(4);
    expect(m.token).toBe('tok');
  });

  it('old token keeps okr_default and no badge-only push', () => {
    const m = buildTokenMessage(entry, data, undefined, { priority: 'normal' });
    expect(m.android?.notification?.channelId).toBe('okr_default');
    expect(m.data).toEqual(data);
  });

  it('badge undefined leaves aps.badge and notification_count out; 0 sets aps.badge 0', () => {
    const none = buildTokenMessage({ ...entry, platform: 'ios' }, data, undefined, { priority: 'normal' });
    expect((none.apns?.payload?.aps as Record<string, unknown>)['badge']).toBeUndefined();
    expect(none.android?.notification && 'notificationCount' in none.android.notification).toBe(false);
    const zero = buildTokenMessage({ ...entry, platform: 'ios' }, data, 0, { priority: 'normal' });
    expect((zero.apns?.payload?.aps as Record<string, unknown>)['badge']).toBe(0);
  });

  it('nativeChannelFor maps sender types', () => {
    expect(nativeChannelFor('chat')).toBe('okr_chat');
    expect(nativeChannelFor('video-call')).toBe('okr_call');
    expect(nativeChannelFor('task')).toBe('okr_tasks');
    expect(nativeChannelFor('calevent')).toBe('okr_events');
    expect(nativeChannelFor('file-transfer')).toBe('okr_default');
    expect(nativeChannelFor('trackRequest')).toBe('okr_default');
    expect(nativeChannelFor('whatever')).toBe('okr_default');
  });
});

describe('badgePartFor (1.127 B1, M5)', () => {
  it('badgePartFor is 0 without registered', () => {
    expect(badgePartFor({ uid: 'u' }, 3, 'task')).toBe(0);
    expect(badgePartFor({ uid: 'u', roles: { registered: false, admin: true } }, 3, 'task')).toBe(0);
  });
  it('passes the count through for a registered account', () => {
    expect(badgePartFor({ uid: 'u', roles: { registered: true } }, 3, 'task')).toBe(3);
  });
  it('is 0 when in-app is off for the source, and only for that one', () => {
    const account = { uid: 'u', roles: { registered: true }, settings: { notifications: { task: [] } } };
    expect(badgePartFor(account, 3, 'task')).toBe(0);
    expect(badgePartFor(account, 3, 'invitation')).toBe(3);
  });
});

describe('platformOf', () => {
  it('accepts the three known platforms only', () => {
    expect(platformOf('ios')).toBe('ios');
    expect(platformOf('android')).toBe('android');
    expect(platformOf('web')).toBe('web');
    expect(platformOf('windows')).toBeUndefined();
    expect(platformOf(undefined)).toBeUndefined();
    expect(platformOf(7)).toBeUndefined();
  });
});

describe('video call message (N5)', () => {
  const data = { type: 'video-call', tenantId: 'scs', title: 'Anruf', body: 'In Raum', url: '/chat', roomId: 'r' };

  it('carries the ledger sum and is no background push', () => {
    const m = buildTokenMessage({ token: 't', uid: 'u', docId: 'd', platform: 'ios' }, data, 2, { priority: 'high', tag: 'call.r' });
    const aps = m.apns?.payload?.aps as Record<string, unknown>;
    expect(aps).not.toHaveProperty('content-available');
    expect(aps['badge']).toBe(2);
    expect(m.apns?.headers?.['apns-push-type']).toBe('alert');
  });

  it('rings on okr_call for an android token', () => {
    const m = buildTokenMessage({ token: 't', uid: 'u', docId: 'd', platform: 'android' }, data, 2, { priority: 'high', tag: 'call.r' });
    expect(m.android?.notification?.channelId).toBe('okr_call');
    expect(m.android?.priority).toBe('high');
    expect(m.android?.notification?.tag).toBe('call.r');
  });
});

describe('classifySendResults', () => {
  const ok = { success: true };
  const fail = (code?: string) => ({ success: false, error: code ? { code } : {} });

  it('counts failures per code and ignores successes', () => {
    const { codes } = classifySendResults([
      ok, fail('messaging/third-party-auth-error'), fail('messaging/third-party-auth-error'), fail(), ok,
    ]);
    expect(codes).toEqual({ 'messaging/third-party-auth-error': 2, unknown: 1 });
  });

  it('prunes unregistered and invalid tokens, wherever they sit', () => {
    const { prune } = classifySendResults([
      fail('messaging/registration-token-not-registered'), ok, fail('messaging/invalid-registration-token'),
    ]);
    expect(prune).toEqual([0, 2]);
  });

  it('prunes invalid-argument only when another message of the same send succeeded', () => {
    expect(classifySendResults([ok, fail('messaging/invalid-argument')]).prune).toEqual([1]);
    // All failed: the payload may be at fault — deleting would wipe every device.
    expect(classifySendResults([fail('messaging/invalid-argument'), fail('messaging/invalid-argument')]).prune).toEqual([]);
  });

  it('never prunes on credential, APNs or transient errors', () => {
    const { prune } = classifySendResults([
      ok,
      fail('messaging/mismatched-credential'),
      fail('messaging/third-party-auth-error'),
      fail('messaging/message-rate-exceeded'),
      fail('messaging/server-unavailable'),
      fail('messaging/internal-error'),
    ]);
    expect(prune).toEqual([]);
  });

  it('returns nothing for an all-success send', () => {
    expect(classifySendResults([ok, ok])).toEqual({ codes: {}, prune: [] });
  });
});

describe('accountTakesPush (1.241)', () => {
  const account = (settings: NotificationPrefs, roles: Record<string, boolean> = {}): UserAccount => ({ uid: 'u', tenants: ['t'], roles, settings });

  it('takes no push for a source that is off', () => expect(accountTakesPush(account({ notifications: { task: [] } }), 'task')).toBe(false));
  it('email only is no push', () => expect(accountTakesPush(account({ notifications: { event: ['email'] } }), 'event')).toBe(false));
  it('without settings the push goes out', () => expect(accountTakesPush({ uid: 'u' }, 'task')).toBe(true));
  it('security always goes out', () => expect(accountTakesPush(account({ notifications: { news: [] }, newsDelivery: ['email'] }), 'security')).toBe(true));
  it('a kiosk always rings', () => {
    expect(accountTakesPush(account({ notifications: { call: [] } }, { kiosk: true }), 'call')).toBe(true);
    expect(accountTakesPush(account({ notifications: { call: [] } }), 'call')).toBe(false);
    expect(accountTakesPush(account({ notifications: { task: [] } }, { kiosk: true }), 'task')).toBe(false);
  });
  it('buildPushData does not send the source', () => {
    const payload: PushPayload = { source: 'task', type: 'task', tenantId: 't', title: 'T', body: 'B', url: '/x' };
    expect('source' in buildPushData(payload)).toBe(false);
  });
});
