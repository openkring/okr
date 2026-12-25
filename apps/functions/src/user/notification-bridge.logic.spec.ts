import { describe, expect, it } from 'vitest';
import { legacyNotifications, type NotificationPrefs, notificationSettingsOf } from '@okr/shared-util-core';

import { bridgeNotifications, changedSwitches } from './notification-bridge.logic';

const N = (over = {}, old = ['email', 'chat']) => ({ notifications: { ...legacyNotifications({ newsDelivery: old }), ...over }, newsDelivery: old, invoiceDelivery: ['email', 'chat'] });
const run = (before: NotificationPrefs, current: NotificationPrefs) => bridgeNotifications(before, current);
const applied = (current: NotificationPrefs, patch: ReturnType<typeof bridgeNotifications>): NotificationPrefs =>
  ({ ...current, ...patch, notifications: { ...(current.notifications as object), ...patch?.notifications } });

describe('bridgeNotifications', () => {
  it('an old app changes the news: news and its dependents follow', () => {
    const patch = run(N(), { ...N(), newsDelivery: ['email'] });
    expect(patch?.notifications).toEqual({ news: ['email'], invitation: ['email'], event: ['email'], journal: ['email'], fileTransfer: ['email'] });
    expect(patch?.newsDelivery).toBeUndefined();
  });
  it('keeps an own choice', () => expect(run(N({ invitation: [] }), { ...N({ invitation: [] }), newsDelivery: ['email'] })?.notifications).not.toHaveProperty('invitation'));
  it('only the email part of chat follows', () =>
    expect(run(N({ chat: ['email'] }), { ...N({ chat: ['email'] }), newsDelivery: ['chat'] })?.notifications?.chat).toEqual([]));
  it('the old field wins when both changed', () => expect(run(N(), { ...N({ news: [] }), newsDelivery: ['email'] })?.notifications?.news).toEqual(['email']));
  it('a new choice goes to the old field', () => expect(run(N(), N({ news: ['email'] }))).toEqual({ newsDelivery: ['email'] }));
  it('an empty choice does not', () => expect(run(N(), N({ news: [] }))).toBeUndefined());
  it('invoice in both directions', () => {
    expect(run(N(), { ...N(), invoiceDelivery: ['post'] })?.notifications).toEqual({ invoice: ['post'] });
    expect(run(N(), N({ invoice: ['post'] }))).toEqual({ invoiceDelivery: ['post'] });
  });
  it('news and invoice in opposite directions in one write', () =>
    expect(run(N(), { ...N({ news: ['email'] }), invoiceDelivery: ['post'] })).toEqual({ newsDelivery: ['email'], notifications: { invoice: ['post'] } }));
  it('leaves a doc without the map alone', () => {
    expect(run({ newsDelivery: ['chat'] }, { newsDelivery: ['email'] })).toBeUndefined();
    for (const notifications of [null, [], 'x', 3]) expect(run(N(), { notifications, newsDelivery: ['email'] })).toBeUndefined();
  });
  it('the migration itself changes nothing', () => expect(run({ newsDelivery: ['email'] }, N({}, ['email']))).toBeUndefined());
  it('the order of a list and a legacy number are no change', () => {
    expect(run(N(), { ...N(), newsDelivery: ['chat', 'email'] })).toBeUndefined();
    expect(run({ ...N({}, ['email']), newsDelivery: 1 }, N({}, ['email']))).toBeUndefined();
  });
  it('does not loop', () => {
    for (const current of [{ ...N(), newsDelivery: ['email'] }, N({ news: ['email'] })]) {
      const patch = run(N(), current);
      expect(patch).toBeDefined();
      expect(run(current, applied(current, patch))).toBeUndefined();
    }
  });
  it('never answers its own write, whatever was stored', () => {
    const olds = [undefined, 1, [], ['chat'], ['email'], ['post', 'email']];
    const news = [undefined, [], ['chat'], ['email'], ['chat', 'post']];
    const docs = olds.flatMap((old) => news.map((source) => ({
      newsDelivery: old, invoiceDelivery: old,
      notifications: { ...(source ? { news: source, invoice: source } : {}), event: ['email'] },
    })));
    for (const before of docs) for (const current of docs) {
      const patch = run(before, current);
      if (patch) expect(run(current, applied(current, patch))).toBeUndefined();
    }
  });
  it('a second run of the same event writes nothing', () => {
    const done = { ...N({ news: ['email'], invitation: ['email'], event: ['email'], journal: ['email'], fileTransfer: ['email'] }), newsDelivery: ['email'] };
    expect(run(N(), done)).toBeUndefined();
  });

  describe('when the doc moved on after the event', () => {
    it('the event of the own copy does not undo a newer choice', () => {
      // news → [email], copied to the old field; the member then switches news off before that copy's event runs
      const chosen = N({ news: ['email'] });
      const copied = { ...chosen, newsDelivery: ['email'] };
      const now = { ...copied, notifications: { ...copied.notifications, news: [] } };
      expect(bridgeNotifications(chosen, now, copied)).toBeUndefined();
    });
    it('a late event copies the newest choice, not its own', () =>
      expect(bridgeNotifications(N({ news: ['email'] }), N({ news: ['chat'] }), N({ news: ['post'] })))
        .toEqual({ newsDelivery: ['chat'] }));
    describe('two saves of an old app', () => {
      const states = [N(), { ...N(), newsDelivery: ['email'] }, { ...N(), newsDelivery: ['chat'] }];
      const [first, second] = [[states[0], states[1]], [states[1], states[2]]];
      const deliver = (events: NotificationPrefs[][]) => {
        let now: NotificationPrefs = states[2];
        for (const [before, after] of events) now = applied(now, bridgeNotifications(before, now, after));
        return notificationSettingsOf(now);
      };
      it('in order, late or repeated: all follow the last one', () => {
        for (const events of [[first, second], [first, first, second], [first, second, first, second]]) {
          expect(deliver(events)).toMatchObject({ news: ['chat'], invitation: ['chat'], fileTransfer: ['chat'], chat: ['chat'] });
        }
      });
      it('in reverse order: news has the last one, the others stay', () =>
        expect(deliver([second, first])).toMatchObject({ news: ['chat'], invitation: ['email', 'chat'], fileTransfer: ['email', 'chat'], chat: ['chat'] }));
    });
    describe('an old app chose email only, then', () => {
      const after = { ...N(), newsDelivery: ['email'], invoiceDelivery: ['email'] };
      const now = (over: object, base: { notifications: object } = after) => ({ ...base, notifications: { ...base.notifications, ...over } });
      const done = applied(after, run(N(), after)) as { notifications: object };

      it('news switched off or changed stays as chosen', () => {
        for (const news of [[], ['chat']]) expect(bridgeNotifications(N(), now({ news }), after)?.notifications).not.toHaveProperty('news');
      });
      it('a changed invoice stays as chosen', () =>
        expect(bridgeNotifications(N(), now({ invoice: ['post'] }), after)?.notifications).not.toHaveProperty('invoice'));
      it('a repeated event leaves news off', () => expect(bridgeNotifications(N(), now({ news: [] }, done), after)).toBeUndefined());
      it('a changed dependent stays as chosen, the others follow', () => {
        const patch = bridgeNotifications(N(), now({ invitation: [] }), after);
        expect(patch?.notifications).not.toHaveProperty('invitation');
        expect(patch?.notifications).toMatchObject({ news: ['email'], event: ['email'] });
      });
      it('a dependent switched on after the event does not follow, though it looks as before', () => {
        const off = { ...N({ invitation: [] }), newsDelivery: ['email'] };
        expect(bridgeNotifications(N({ invitation: [] }), now({ invitation: ['email', 'chat'] }, off), off)?.notifications).not.toHaveProperty('invitation');
      });
      it('of chat only the email part counts as changed', () => {
        const chatOnly = { ...after, newsDelivery: ['chat'] };
        expect(bridgeNotifications(N(), now({ chat: ['email'] }, chatOnly), chatOnly)?.notifications?.chat).toEqual([]);
        // chat had no email; the member switched it on after the old app dropped email for the news
        const own = { ...N({ chat: ['chat'] }), newsDelivery: ['chat'] };
        expect(bridgeNotifications(N({ chat: ['chat'] }), now({ chat: ['email', 'chat'] }, own), own)?.notifications).not.toHaveProperty('chat');
      });
    });
    it('chat chosen for the first time after the event stays as chosen', () => {
      const before = { notifications: { task: [] }, newsDelivery: ['chat'] };
      const after = { ...before, newsDelivery: ['email'] };
      const now = { ...after, notifications: { task: [], chat: ['chat'] } };
      expect(bridgeNotifications(before, now, after)?.notifications).not.toHaveProperty('chat');
    });
    it('a news choice copied to the old field never moves the others', () => {
      const after = { ...N(), newsDelivery: ['email'] };
      const chosen = { ...after, newsDelivery: ['chat'], notifications: { ...after.notifications, news: ['chat'] } };
      // late: the others stay
      expect(bridgeNotifications(N(), chosen, after)).toBeUndefined();
      // repeated: the others keep what the old app saved
      const done = applied(after, run(N(), after));
      const later = { ...done, newsDelivery: ['chat'], notifications: { ...(done.notifications as object), news: ['chat'] } };
      expect(bridgeNotifications(N(), later, after)).toBeUndefined();
    });
    it('a late event of a new choice does not undo what an old app saved after it', () =>
      expect(bridgeNotifications(N(), { ...N({ news: ['email'] }), newsDelivery: ['chat'] }, N({ news: ['email'] }))).toBeUndefined());
    it('writes nothing when a later event already did it', () =>
      expect(bridgeNotifications(N(), { ...N({ news: ['chat'] }), newsDelivery: ['chat'] }, N({ news: ['email'] }))).toBeUndefined());
  });

  it('a first choice on a doc without the map does not move the sources that still follow the old field', () => {
    const before = { newsDelivery: ['email', 'chat'] };
    const current = { ...before, notifications: { news: ['email'] } };
    const next = applied(current, run(before, current));
    expect(next.newsDelivery).toEqual(['email']);
    expect(notificationSettingsOf(next)).toEqual(notificationSettingsOf(current));
  });
});

describe('changedSwitches', () => {
  it('switches', () => {
    expect(changedSwitches(N(), N({ task: [], chat: [] }))).toEqual({ tasks: true, invitations: false, chatOff: true });
    expect(changedSwitches(N(), N({ chat: ['chat'] })).chatOff).toBe(false);
    expect(changedSwitches({ newsDelivery: ['email'] }, N({}, ['email']))).toEqual({ tasks: false, invitations: false, chatOff: false });
  });
  it('switching on counts for tasks and invitations, not for chat', () =>
    expect(changedSwitches(N({ task: [], invitation: [], chat: [] }), N())).toEqual({ tasks: true, invitations: true, chatOff: false }));
  it('an old field on a doc without the map counts too', () =>
    expect(changedSwitches({ newsDelivery: ['chat'] }, { newsDelivery: ['email'] })).toEqual({ tasks: false, invitations: true, chatOff: false }));
});
