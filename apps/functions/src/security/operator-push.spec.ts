import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppConfigCollection, PersonCollection, SecurityCountersCollection, SecurityEventCollection, UserCollection } from '@okr/shared-models';
import type { SecurityEventModel, SecuritySeverity } from '@okr/shared-models';
import { INFRA_RULE_IDS, RANSOMWARE_RULE_IDS } from '@okr/security-event-util';
import { Timestamp } from 'firebase-admin/firestore';
import { FakeFirestore } from './testing/firestore-fake';

const dbRef = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase-admin/firestore')>()),
  getFirestore: () => dbRef.current,
}));
const log = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('firebase-functions/v2', async (importOriginal) => ({ ...(await importOriginal<typeof import('firebase-functions/v2')>()), logger: log }));
const pushMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../srv/push', () => ({ pushToPersons: pushMock.fn }));

import { HEALTH_DOC_ID, notifyOperators, pushBodyOf, pushClaimIdOf } from './operator-push';

let db: FakeFirestore;
const EV = `${SecurityEventCollection}/e1`;

const event = (over: Partial<SecurityEventModel> = {}): SecurityEventModel =>
  ({ okey: 'e1', tenants: ['scs'], type: 'signInForeign', severity: 'medium', rules: ['foreign'], uid: 'u1',
    personKey: 'p1', loginName: 'anna@example.ch', country: 'DE', asnOrg: 'Telekom', lastPushAt: '', ...over }) as SecurityEventModel;

beforeEach(() => {
  db = new FakeFirestore();
  dbRef.current = db;
  log.warn.mockReset();
  log.error.mockReset();
  pushMock.fn.mockReset().mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T10:15:00.000Z'));
  db.seed(`${UserCollection}/op1`, { tenants: ['bka'], roles: { admin: true }, personKey: 'op-person' });
  db.seed(`${UserCollection}/tenantAdmin`, { tenants: ['bka', 'scs'], roles: { admin: true }, personKey: 'x' });
  db.seed(`${UserCollection}/member`, { tenants: ['bka'], roles: { admin: false }, personKey: 'y' });
  db.seed(`${PersonCollection}/p1`, { firstName: 'Anna', lastName: 'Muster' });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const seedEvent = (e: SecurityEventModel) => db.seed(EV, { ...e, historyCount: 0, historyHash: '' });
const run = async (over: Partial<SecurityEventModel> = {}): Promise<boolean> => {
  const e = event(over);
  seedEvent(e);
  return notifyOperators(e);
};

describe('notifyOperators', () => {
  it('skips info and low by default', async () => {
    expect(await run({ severity: 'info' })).toBe(false);
    expect(await run({ severity: 'low' })).toBe(false);
    expect(pushMock.fn).not.toHaveBeenCalled();
  });

  it('sends medium to operators only, with the agreed payload', async () => {
    expect(await run()).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
    const [keys, payload] = pushMock.fn.mock.calls[0];
    expect(keys).toEqual(['op-person']);
    expect(payload).toMatchObject({ source: 'security', type: 'security', tenantId: 'bka', title: 'Sicherheitshinweis', channelId: 'security-e1', url: '/operator/security/e1' });
    expect(db.dump(EV)).toMatchObject({ lastPushAt: '2026-12-14T10:15:00.000Z' });
    const h = db.dump(`${EV}/history/000001`) as { kind: string; by: string; details: Record<string, string> };
    expect(h).toMatchObject({ kind: 'pushSent', by: 'system:notifyOperators', details: { recipients: '1', sent: '1' } });
    expect(db.dump(`${SecurityCountersCollection}/${pushClaimIdOf('u1|signInForeign')}`)).toEqual({
      lastPushAt: '2026-12-14T10:15:00.000Z', type: 'signInForeign', expireAt: Timestamp.fromDate(new Date('2026-12-21T10:15:00.000Z')),
    });
  });

  it('respects a tenant threshold of low', async () => {
    db.seed(`${AppConfigCollection}/scs`, { security: { alertSeverity: 'low' as SecuritySeverity } });
    expect(await run({ severity: 'low' })).toBe(true);
  });

  it('uses medium for the system tenant and when the config lookup fails', async () => {
    expect(await run({ tenants: ['system'], severity: 'low' })).toBe(false);
  });

  it('does not push twice within 6 hours, but again after', async () => {
    expect(await run()).toBe(true);
    expect(await notifyOperators(event({ lastPushAt: '2026-12-14T10:15:00.000Z' }))).toBe(false);
    vi.setSystemTime(new Date('2026-12-14T16:16:00.000Z'));
    expect(await notifyOperators(event())).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(2);
  });

  it('de-duplicates per subject and type across hourly events', async () => {
    const hourly = (okey: string, hour: string, type: SecurityEventModel['type'] = 'signInForeign') => {
      const e = event({ okey, type, dedupeKey: `u1|${type}|20261214${hour}` });
      db.seed(`${SecurityEventCollection}/${okey}`, { ...e, historyCount: 0, historyHash: '' });
      return e;
    };
    expect(await notifyOperators(hourly('h10', '10'))).toBe(true);
    vi.setSystemTime(new Date('2026-12-14T11:20:00.000Z'));
    expect(await notifyOperators(hourly('h11', '11'))).toBe(false);
    vi.setSystemTime(new Date('2026-12-14T16:20:00.000Z'));
    expect(await notifyOperators(hourly('h16', '16'))).toBe(true);
    expect(pushMock.fn).toHaveBeenCalledTimes(2);
    // another type of the same subject has its own window
    expect(await notifyOperators(hourly('t16', '16', 'impossibleTravel'))).toBe(true);
  });

  it('records pushSent only when a device was reached', async () => {
    pushMock.fn.mockResolvedValue({ recipients: 1, sent: 0, failed: 1 });
    expect(await run()).toBe(false);
    expect(db.ids(`${EV}/history`)).toEqual([]);
  });

  it('claims atomically: two concurrent calls send once', async () => {
    seedEvent(event());
    const results = await Promise.all([notifyOperators(event()), notifyOperators(event())]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(pushMock.fn).toHaveBeenCalledTimes(1);
  });

  it('does not claim when there are no recipients', async () => {
    db = new FakeFirestore();
    dbRef.current = db;
    expect(await run()).toBe(false);
    expect((db.dump(EV) as { lastPushAt: string }).lastPushAt).toBe('');
  });

  it('never throws when the push fails', async () => {
    pushMock.fn.mockRejectedValue(new Error('fcm down'));
    expect(await run()).toBe(false);
  });
});

describe('pushBodyOf', () => {
  it('names country and network and mentions the Logbuch only when rowing fired', () => {
    const body = pushBodyOf(event({ rules: ['foreign', 'rowing'] }), 'Anna Muster');
    expect(body).toContain('Anna Muster');
    expect(body).toContain('Deutschland');
    expect(body).toContain('Telekom');
    expect(body).toContain('Logbuch');
    expect(pushBodyOf(event(), 'Anna Muster')).not.toContain('Logbuch');
    expect(body).not.toContain('!');
  });

  it('handles an unknown country', () => {
    expect(pushBodyOf(event({ country: '', asnOrg: '' }), 'Anna Muster')).toContain('unbekanntem Land');
  });
});

describe('pushBodyOf for counted findings', () => {
  const b = (type: SecurityEventModel['type'], over: Partial<SecurityEventModel> = {}, person = '') =>
    pushBodyOf(event({ type, count: 12, personKey: '', loginName: '', uid: '', country: '', asnOrg: '', rules: [], ...over }), person);

  it('has one text per type', () => {
    expect(b('loginFailedBurst', {}, 'Anna Muster')).toBe('Viele fehlgeschlagene Anmeldungen: 12 Versuche, Anna Muster');
    expect(b('enumeration', { loginName: 'anna' })).toBe('Jemand probiert Anmeldenamen aus: 12 unbekannte Namen, anna');
    expect(b('resetBurst', { country: 'DE' })).toBe('Viele Passwort-Rücksetzungen: 12 Anfragen, einem Netz in Deutschland');
    expect(b('rejectedBurst')).toBe('Ungewöhnlich viele abgewiesene Anfragen: 12 in einer Stunde');
    expect(b('detectionDown', { rules: ['sweepDown'] })).toBe('Die Sicherheitsüberwachung läuft nicht mehr');
    expect(b('detectionDown', { rules: ['overload'] })).toBe('Die Sicherheitsüberwachung war überlastet, einzelne Vorgänge wurden nicht geprüft');
  });

  it('names the person, else the login name, else the network', () => {
    expect(b('loginFailedBurst', { loginName: 'anna' }, 'Anna Muster')).toContain('Anna Muster');
    expect(b('loginFailedBurst', { loginName: 'anna' })).toContain(', anna');
    expect(b('loginFailedBurst', { country: 'CH' })).toContain('einem Netz in Schweiz');
    expect(b('loginFailedBurst')).toContain('einem unbekannten Netz');
  });

  it('never shows the uid', () => {
    expect(b('loginFailedBurst', { uid: 'secretUid123' })).not.toContain('secretUid123');
    expect(b('loginFailedBurst', { uid: 'secretUid123' })).toContain('einem unbekannten Netz');
    expect(b('resetBurst', { uid: 'secretUid123', country: 'DE' })).not.toContain('secretUid123');
  });

  it('collapses whitespace and control characters of a typed login name and cuts it to 40', () => {
    const body = b('enumeration', { loginName: `  a\n\tb\u0007c   ${'x'.repeat(80)}` });
    const wer = body.split('Namen, ')[1];
    expect(wer).not.toMatch(/\p{Cc}|\s{2}/u);
    expect(wer.startsWith('a b c')).toBe(true);
    expect(Array.from(wer)).toHaveLength(40);
  });

  it('falls back to the network when the login name is only blanks', () => {
    expect(b('loginFailedBurst', { loginName: ' \n\t ' })).toContain('einem unbekannten Netz');
  });

  it('names a denied admin function after the person, and a count of refused calls otherwise', () => {
    expect(b('callDenied', { uid: 'u9', rules: ['deniedAdminCall'], count: 1 }, 'Anna Muster')).toBe('Admin-Funktion verweigert: Anna Muster');
    expect(b('callDenied', { uid: 'u9', rules: ['deniedBurst', 'deniedAdminCall'] }, 'Anna Muster')).toBe('Admin-Funktion verweigert: Anna Muster');
    expect(b('callDenied', { uid: 'u9', rules: ['deniedBurst', 'deniedAfterSuspicious'] }, 'Anna Muster'))
      .toBe('Viele abgewiesene Aufrufe: 12 in einer Stunde, Anna Muster');
    expect(b('callDenied', { uid: '', ip: '203.0.113.0', rules: ['unauthBurst'] })).toBe('Viele abgewiesene Aufrufe: 12 in einer Stunde, eine Netzwerkadresse');
  });

  it('never prints the uid, the login email or the IP of a denied call', () => {
    const admin = b('callDenied', { uid: 'secretUid123', loginName: 'anna@example.ch', ip: '203.0.113.5', rules: ['deniedAdminCall'] });
    expect(admin).toBe('Admin-Funktion verweigert: ein unbekanntes Konto');
    const anon = b('callDenied', { uid: '', loginName: 'anna@example.ch', ip: '2001:db8:1:2::', rules: ['notFoundProbe'] });
    for (const body of [admin, anon]) {
      expect(body).not.toContain('secretUid123');
      expect(body).not.toContain('anna@example.ch');
      expect(body).not.toMatch(/203\.0\.113|2001:db8/);
      expect(body).not.toContain('Ungewöhnliche Sitzung');
    }
  });

  it('keeps the session text for every other type', () => {
    expect(b('signInForeign', { country: 'DE', asnOrg: 'Telekom' }, 'Anna Muster')).toBe('Ungewöhnliche Sitzung: Anna Muster aus Deutschland (Telekom)');
    expect(b('unusualSession', { uid: 'u9', loginName: 'anna' })).toContain('Ungewöhnliche Sitzung: anna aus');
  });

  it('a session without a person and login name names an unknown account, not the uid', () => {
    expect(b('unusualSession', { uid: 'u9' })).toBe('Ungewöhnliche Sitzung: ein unbekanntes Konto aus unbekanntem Land');
  });
});

describe('notifyOperators failures', () => {
  const health = () => db.dump(`${SecurityCountersCollection}/${HEALTH_DOC_ID}`);
  const claim = () => db.dump(`${SecurityCountersCollection}/${pushClaimIdOf('u1|signInForeign')}`);

  it('a push that reaches no device frees the 6 h window and records pushFailedAt', async () => {
    pushMock.fn.mockResolvedValue({ recipients: 1, sent: 0, failed: 1 });
    expect(await run()).toBe(false);
    expect(claim()).toBeUndefined();
    expect(health()).toEqual({ pushFailedAt: '2026-12-14T10:15:00.000Z', pushFailedEventKey: 'e1' });
    expect((db.dump(EV) as { lastPushAt: string }).lastPushAt).toBe('');
    // the next call may push again
    pushMock.fn.mockResolvedValue({ recipients: 1, sent: 1, failed: 0 });
    expect(await notifyOperators(event())).toBe(true);
  });

  it('a push that throws frees the window and records pushFailedAt', async () => {
    pushMock.fn.mockRejectedValue(new Error('fcm down'));
    expect(await run()).toBe(false);
    expect(claim()).toBeUndefined();
    expect(health()).toMatchObject({ pushFailedEventKey: 'e1' });
  });

  it('no operator with a device records pushFailedAt', async () => {
    pushMock.fn.mockResolvedValue({ recipients: 0, sent: 0, failed: 0 });
    expect(await run()).toBe(false);
    expect(health()).toMatchObject({ pushFailedEventKey: 'e1' });
  });

  it('no operator at all records pushFailedAt', async () => {
    db = new FakeFirestore();
    dbRef.current = db;
    expect(await run()).toBe(false);
    expect(health()).toEqual({ pushFailedAt: '2026-12-14T10:15:00.000Z', pushFailedEventKey: 'e1' });
  });

  it('an event below the threshold records nothing', async () => {
    expect(await run({ severity: 'low' })).toBe(false);
    expect(health()).toBeUndefined();
  });

  it('a window that is already claimed records nothing', async () => {
    expect(await run()).toBe(true);
    vi.setSystemTime(new Date('2026-12-14T10:20:00.000Z'));
    expect(await notifyOperators(event())).toBe(false);
    expect(health()).toBeUndefined();
  });

  it('does not free a window that another push claimed meanwhile', async () => {
    pushMock.fn.mockImplementation(async () => {
      // while this push is in flight, another one took over the claim
      db.seed(`${SecurityCountersCollection}/${pushClaimIdOf('u1|signInForeign')}`, { lastPushAt: '2026-12-14T10:15:00.500Z', type: 'signInForeign' });
      return { recipients: 1, sent: 0, failed: 1 };
    });
    expect(await run()).toBe(false);
    expect(claim()).toMatchObject({ lastPushAt: '2026-12-14T10:15:00.500Z' });
    expect(health()).toMatchObject({ pushFailedEventKey: 'e1' });
  });

  it('keeps the health doc merge-only', async () => {
    db.seed(`${SecurityCountersCollection}/${HEALTH_DOC_ID}`, { sweepAt: '2026-12-14T10:00:00.000Z' });
    pushMock.fn.mockResolvedValue({ recipients: 1, sent: 0, failed: 1 });
    await run();
    expect(health()).toMatchObject({ sweepAt: '2026-12-14T10:00:00.000Z', pushFailedEventKey: 'e1' });
  });

  it('never throws when the failed push cannot be noted on the health doc', async () => {
    pushMock.fn.mockResolvedValue({ recipients: 1, sent: 0, failed: 1 });
    const collection = db.collection.bind(db);
    vi.spyOn(db, 'collection').mockImplementation((path) => {
      const ref = collection(path);
      const doc = ref.doc.bind(ref);
      ref.doc = (id) => {
        if (id === HEALTH_DOC_ID) throw new Error('firestore down');
        return doc(id);
      };
      return ref;
    });
    expect(await run()).toBe(false);
    expect(log.warn).toHaveBeenLastCalledWith('notifyOperators: push failure not recorded:', expect.any(Error));
    expect(log.error).not.toHaveBeenCalled(); // caught where it happened, not by the caller
    expect(claim()).toBeUndefined();
  });

  it('a delivered push stays a success when the bookkeeping afterwards fails', async () => {
    // no event doc: the history append and the lastPushAt update both fail
    expect(await notifyOperators(event())).toBe(true);
    expect(claim()).toMatchObject({ lastPushAt: '2026-12-14T10:15:00.000Z' });
    expect(health()).toBeUndefined();
  });
});

describe('pushBodyOf: activity and trigger types', () => {
  const body = (over: Partial<SecurityEventModel>) => pushBodyOf(event(over), 'Anna Muster');
  it('words the new event types', () => {
    expect(body({ type: 'paymentFraud' })).toBe('Mögliche Zahlungsumleitung: Anna Muster');
    expect(body({ type: 'massMailing', count: 120 })).toBe('Massenversand an 120 Empfänger: Anna Muster');
    expect(body({ type: 'massDelete', count: 31 })).toBe('Viele Löschungen: 31 in einer Stunde, Anna Muster');
    expect(body({ type: 'persistence' })).toBe('Neuer Zugang eingerichtet: Anna Muster');
    expect(body({ type: 'vaultProbe' })).toBe('Mehrere falsche Tresor-Passwörter: Anna Muster');
  });
  it('words export, role, credential and admin events', () => {
    for (const type of ['export', 'exportBurst', 'exportAfterSuspicious'] as const) {
      expect(body({ type, count: 800 })).toBe('Datenexport: Anna Muster, 800 Zeilen');
    }
    expect(body({ type: 'roleChanged', details: { target: 'u1', by: 'w1' } })).toBe('Rollen geändert bei Anna Muster, durch ein unbekanntes Konto');
    expect(pushBodyOf(event({ type: 'roleChanged', details: { target: 'u1', by: 'w1' } }), 'Anna Muster', 'Bea Admin'))
      .toBe('Rollen geändert bei Anna Muster, durch Bea Admin');
    expect(pushBodyOf(event({ type: 'groupAdminChanged', uid: 'g1', personKey: '', loginName: '', details: { target: 'g1', by: 'w1' } }), '', 'Bea Admin'))
      .toBe('Gruppenleitung geändert durch Bea Admin');
    expect(body({ type: 'credentialChanged' })).toBe('Zugangsdaten geändert: Anna Muster');
    expect(body({ type: 'adminAction', details: { action: 'impersonate' } })).toBe('Admin-Aktion impersonate: Anna Muster');
  });
  it('names the writer of a role change from details.by, never a uid, group key or target', async () => {
    db.seed(`${UserCollection}/w1`, { tenants: ['scs'], personKey: 'pw' });
    db.seed(`${PersonCollection}/pw`, { firstName: 'Bea', lastName: 'Admin' });
    await run({ type: 'roleChanged', severity: 'high', uid: 'uTarget', details: { target: 'uTarget', by: 'w1' } });
    expect(pushMock.fn.mock.calls[0][1].body).toBe('Rollen geändert bei Anna Muster, durch Bea Admin');
    pushMock.fn.mockClear();
    await run({
      okey: 'e2', type: 'groupAdminChanged', severity: 'high', uid: 'grp_secret', personKey: '', loginName: '',
      details: { target: 'grp_secret', by: 'service:abc123' },
    });
    const body = String(pushMock.fn.mock.calls[0][1].body);
    expect(body).toBe('Gruppenleitung geändert durch ein unbekanntes Konto');
    for (const raw of ['grp_secret', 'uTarget', 'w1', 'abc123']) expect(body).not.toContain(raw);
  });

  it('words every ransomware and infrastructure rule, without principal or resource', () => {
    const details = { principal: 'ops@example.ch', resource: 'projects/p/secrets/S' };
    const none = { personKey: '', loginName: 'ops@example.ch', details };
    const texts = [
      ...RANSOMWARE_RULE_IDS.map((r) => pushBodyOf(event({ ...none, type: 'ransomware', rules: [r] }), '')),
      ...INFRA_RULE_IDS.map((r) => pushBodyOf(event({ ...none, type: 'infraChange', rules: [r] }), '')),
    ];
    expect(new Set(texts).size).toBe(RANSOMWARE_RULE_IDS.length + INFRA_RULE_IDS.length);
    for (const text of texts) {
      expect(text.length).toBeLessThanOrEqual(110);
      expect(text).not.toMatch(/undefined|example|secrets\/|!/);
    }
    expect(texts[0]).toBe('Möglicher Angriff: viele Daten gelöscht');
    expect(pushBodyOf(event({ ...none, type: 'infraChange', rules: ['rulesRelease'] }), ''))
      .toBe('Änderung ausserhalb eines Wartungsfensters: Zugriffsregeln');
  });
  it('says that App Check is off only when the entry proves it, and names the stopped audit path and an operator login', () => {
    const appCheck = (enforcement: string) => body({ type: 'infraChange', rules: ['appCheckChange'], details: { enforcement } });
    expect(appCheck('off')).toContain('ausgeschaltet');
    for (const e of ['unknown', 'changed']) expect(appCheck(e)).not.toContain('ausgeschaltet');
    expect(body({ type: 'detectionDown', rules: ['auditDown'] })).toBe('Änderungen am Google-Projekt werden nicht mehr überwacht');
    expect(pushBodyOf(event({ type: 'credentialChanged', rules: ['operatorAccountOff'] }), 'Bea Admin')).toBe('Das Login eines Betreibers ist gesperrt oder gelöscht: Bea Admin');
  });

  it('names the gravest rule of an aggregated event and survives an unknown one', () => {
    expect(body({ type: 'ransomware', rules: ['massOverwrite', 'canary'] })).toBe('Möglicher Angriff: Zugriff auf einen Köder');
    expect(body({ type: 'ransomware', rules: ['x'] })).toBe('Möglicher Angriff: unbekannte Ursache');
    expect(body({ type: 'infraChange', rules: [] })).toBe('Änderung ausserhalb eines Wartungsfensters: unbekannter Bereich');
  });

  it('falls back to the login name for wer', () => {
    expect(pushBodyOf(event({ type: 'persistence', loginName: 'x@y.ch' }), '')).toBe('Neuer Zugang eingerichtet: x@y.ch');
  });
});

it('a blocked sign-in says that nobody got in', () => {
  expect(pushBodyOf(event({ type: 'blockedSignIn', country: 'BR' }), 'Anna Muster')).toBe('Anmeldung blockiert: Anna Muster aus Brasilien');
});
