import { describe, expect, it } from 'vitest';
import { UserModel, withoutServerFields } from './user.model';

describe('withoutServerFields', () => {
  const user = Object.assign(new UserModel('scs'), { okey: 'u1', activeTripKey: 't1', diaryConsents: [{ tenantId: 'bka', uid: 'uBka', sources: ['tracker' as const] }] });
  it('leaves the field out of the write', () => expect('diaryConsents' in withoutServerFields(user)).toBe(false));
  it('leaves activeTripKey out of the write', () => expect('activeTripKey' in withoutServerFields(user)).toBe(false));
  it('leaves notifications out of the write', () => expect('notifications' in withoutServerFields(user)).toBe(false));
  it('leaves the two old delivery fields out of the write', () => {
    expect('newsDelivery' in withoutServerFields(user)).toBe(false);
    expect('invoiceDelivery' in withoutServerFields(user)).toBe(false);
  });
  it('leaves the AI consent out of the write: a form opened earlier must not undo a «no»', () => {
    const copy = withoutServerFields(Object.assign(new UserModel('scs'), { aiConsent: 'granted' as const, aiConsentVersion: '1', aiConsentAt: '20261228' }));
    expect(['aiConsent', 'aiConsentVersion', 'aiConsentAt'].filter((field) => field in copy)).toEqual([]);
  });
  it('keeps everything else', () => expect(withoutServerFields(user).okey).toBe('u1'));
  it('leaves the given user alone', () => {
    withoutServerFields(user);
    expect(user.diaryConsents).toHaveLength(1);
  });
});

describe('UserModel', () => {
  it('does not share the notification arrays', () => expect(new UserModel('t').notifications.news).not.toBe(new UserModel('t').notifications.news));
});
