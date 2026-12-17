import { describe, expect, it } from 'vitest';
import { evaluateSessionRules, severityAtLeast, severityOf, SessionSignals } from './security-rules';

const NOW = '2026-12-14T12:00:00.000Z';
const minutesAgo = (m: number) => new Date(Date.parse(NOW) - m * 60_000).toISOString();

function base(over: Partial<SessionSignals> = {}): SessionSignals {
  return {
    now: NOW,
    country: 'CH',
    asn: 3303,
    deviceFingerprint: 'Chrome|macOS|web',
    allowedCountries: ['CH', 'DE', 'AT', 'IT', 'FR', 'LI'],
    knownAsns: [3303],
    knownDevices: ['Chrome|macOS|web'],
    isPrivileged: false,
    openTripStartedAt: null,
    otherActiveSessions: [],
    recentCountries: [],
    passwordResetAt: null,
    isDormant: false,
    ...over,
  };
}

describe('evaluateSessionRules', () => {
  it('scores a Swiss session on a known network 0 / info', () => {
    expect(evaluateSessionRules(base())).toEqual({ rules: [], score: 0, severity: 'info' });
  });
  it('fires foreign for US at 60 / medium', () => {
    expect(evaluateSessionRules(base({ country: 'US' }))).toMatchObject({ rules: ['foreign'], score: 60, severity: 'medium' });
  });
  it('does not fire foreign for DE (neighbour)', () => {
    expect(evaluateSessionRules(base({ country: 'DE' })).rules).toEqual([]);
  });
  it('does not fire foreign for an unknown country', () => {
    expect(evaluateSessionRules(base({ country: '' })).rules).toEqual([]);
  });
  it('fires travel for CH then US within 2 h', () => {
    const r = evaluateSessionRules(base({ country: 'US', recentCountries: [{ country: 'CH', at: minutesAgo(30) }] }));
    expect(r.rules).toEqual(['foreign', 'travel']);
    expect(r.score).toBe(130);
    expect(r.severity).toBe('high');
  });
  it('ignores recent countries older than 2 h, empty or equal', () => {
    const r = evaluateSessionRules(
      base({
        country: 'DE',
        recentCountries: [
          { country: 'CH', at: minutesAgo(180) },
          { country: '', at: minutesAgo(10) },
          { country: 'DE', at: minutesAgo(10) },
        ],
      }),
    );
    expect(r.rules).toEqual([]);
  });
  it('never fires travel for an unknown current country', () => {
    expect(evaluateSessionRules(base({ country: '', recentCountries: [{ country: 'CH', at: minutesAgo(5) }] })).rules).toEqual([]);
  });
  it('multiplies by 1.5 for a privileged user', () => {
    const r = evaluateSessionRules(base({ isPrivileged: true, asn: 1, deviceFingerprint: 'x|y|z' }));
    expect(r).toEqual({ rules: ['newNet', 'newDevice'], score: 45, severity: 'low' });
  });
  it('rounds the privileged score down', () => {
    expect(evaluateSessionRules(base({ isPrivileged: true, asn: 1 })).score).toBe(22);
  });
  it('fires vpnHosting for a hosting ASN', () => {
    const r = evaluateSessionRules(base({ asn: 16509, knownAsns: [16509] }));
    expect(r).toMatchObject({ rules: ['vpnHosting'], score: 25, severity: 'info' });
  });
  it('fires rowing only after 10 minutes on the water', () => {
    expect(evaluateSessionRules(base({ openTripStartedAt: minutesAgo(5) })).rules).toEqual([]);
    expect(evaluateSessionRules(base({ openTripStartedAt: minutesAgo(15) }))).toMatchObject({ rules: ['rowing'], score: 40, severity: 'low' });
  });
  it('fires parallel only across country and ASN', () => {
    expect(evaluateSessionRules(base({ otherActiveSessions: [{ country: 'CH', asn: 9 }] })).rules).toEqual([]);
    expect(evaluateSessionRules(base({ otherActiveSessions: [{ country: 'DE', asn: 3303 }] })).rules).toEqual([]);
    expect(evaluateSessionRules(base({ otherActiveSessions: [{ country: 'DE', asn: 9 }] }))).toMatchObject({ rules: ['parallel'], score: 30, severity: 'low' });
  });
  it('never fires parallel for an unknown country', () => {
    expect(evaluateSessionRules(base({ country: '', otherActiveSessions: [{ country: 'DE', asn: 9 }] })).rules).toEqual([]);
  });
  it('ignores newNet/newDevice on the first session ever', () => {
    expect(evaluateSessionRules(base({ knownAsns: [], knownDevices: [] })).rules).toEqual([]);
  });
  it('does not fire newNet for an unknown asn (0)', () => {
    expect(evaluateSessionRules(base({ asn: 0 })).rules).toEqual([]);
  });
  it('fires pwReset with a new network within 1 h of the reset', () => {
    for (const minutes of [0, 5, 60]) {
      expect(evaluateSessionRules(base({ asn: 1, passwordResetAt: minutesAgo(minutes) })), `${minutes} min`)
        .toMatchObject({ rules: ['newNet', 'pwReset'], score: 55, severity: 'low' });
    }
  });
  it('does not fire pwReset after 61 min, nor for a reset after the sign-in', () => {
    expect(evaluateSessionRules(base({ asn: 1, passwordResetAt: minutesAgo(61) })).rules).toEqual(['newNet']);
    expect(evaluateSessionRules(base({ asn: 1, passwordResetAt: minutesAgo(-1) })).rules).toEqual(['newNet']);
  });
  it('does not fire pwReset on a known network, dormant or not', () => {
    expect(evaluateSessionRules(base({ passwordResetAt: minutesAgo(5) })).rules).toEqual([]);
    expect(evaluateSessionRules(base({ passwordResetAt: minutesAgo(5), isDormant: true })).rules).toEqual([]);
  });
  it('scores pwReset on a new network with a new device 70 / medium', () => {
    const r = evaluateSessionRules(base({ asn: 1, deviceFingerprint: 'x|y|z', passwordResetAt: minutesAgo(5) }));
    expect(r).toEqual({ rules: ['newNet', 'newDevice', 'pwReset'], score: 70, severity: 'medium' });
  });
  it('fires pwReset and dormant for a dormant account without any known network', () => {
    const r = evaluateSessionRules(base({ knownAsns: [], knownDevices: [], isDormant: true, passwordResetAt: minutesAgo(5) }));
    expect(r).toEqual({ rules: ['pwReset', 'dormant'], score: 70, severity: 'medium' });
  });
  it('scores a new member who sets the first password 0', () => {
    const r = evaluateSessionRules(base({ knownAsns: [], knownDevices: [], passwordResetAt: minutesAgo(5) }));
    expect(r).toEqual({ rules: [], score: 0, severity: 'info' });
  });
  it('fires dormant on a network that is not known, also when none is known', () => {
    expect(evaluateSessionRules(base({ asn: 1, isDormant: true }))).toMatchObject({ rules: ['newNet', 'dormant'], score: 45 });
    expect(evaluateSessionRules(base({ knownAsns: [], isDormant: true }))).toMatchObject({ rules: ['dormant'], score: 30, severity: 'low' });
  });
  it('does not fire dormant on a known network', () => {
    expect(evaluateSessionRules(base({ isDormant: true })).rules).toEqual([]);
  });
  it('fires neither pwReset nor dormant for an unknown asn (0)', () => {
    expect(evaluateSessionRules(base({ asn: 0, passwordResetAt: minutesAgo(5), isDormant: true })).rules).toEqual([]);
    expect(evaluateSessionRules(base({ asn: 0, knownAsns: [], passwordResetAt: minutesAgo(5), isDormant: true })).rules).toEqual([]);
  });
});

describe('severityOf / severityAtLeast', () => {
  it('maps scores to severity at 29/30/59/60/89/90', () => {
    expect([29, 30, 59, 60, 89, 90].map(severityOf)).toEqual(['info', 'low', 'low', 'medium', 'medium', 'high']);
  });
  it('compares severities', () => {
    expect(severityAtLeast('high', 'medium')).toBe(true);
    expect(severityAtLeast('medium', 'medium')).toBe(true);
    expect(severityAtLeast('low', 'medium')).toBe(false);
    expect(severityAtLeast('info', 'info')).toBe(true);
  });
});
