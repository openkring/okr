import { describe, expect, it } from 'vitest';
import {
  DENIAL_CODES, DENIAL_RULE_IDS, DENIAL_RULE_SCORES, DENIAL_THRESHOLDS, evaluateAdminDenial, evaluateDenials,
  type DenialSample,
} from './denial-rules';

const sample = (by: 'uid' | 'ip', counts: Partial<DenialSample['counts']> = {}, impersonated = false): DenialSample => ({
  by, impersonated,
  counts: { 'permission-denied': {}, 'not-found': {}, unauthenticated: {}, ...counts },
});
const no = { suspicious: false };

describe('constants', () => {
  it('scores, ids, codes, thresholds', () => {
    expect(DENIAL_RULE_SCORES).toEqual({
      deniedAdminCall: 70, deniedBurst: 50, notFoundProbe: 50, unauthBurst: 40, deniedAfterSuspicious: 30, deniedImpersonated: 20,
    });
    expect(DENIAL_RULE_IDS).toHaveLength(6);
    expect(DENIAL_CODES).toEqual(['permission-denied', 'not-found', 'unauthenticated']);
    expect(DENIAL_THRESHOLDS).toEqual({ deniedBurst: 5, deniedBurstFunctions: 2, notFound: 20, unauth: 20 });
  });
});

describe('evaluateDenials', () => {
  it('D2: 5 denials over 2 labels', () => {
    const r = evaluateDenials(sample('uid', { 'permission-denied': { a: 3, b: 2 } }), no);
    expect(r.rules).toEqual(['deniedBurst']);
    expect(r.score).toBe(50);
  });
  it('D2: 5 over one label does not fire; 4 over two does not fire', () => {
    expect(evaluateDenials(sample('uid', { 'permission-denied': { a: 5 } }), no).rules).toEqual([]);
    expect(evaluateDenials(sample('uid', { 'permission-denied': { a: 2, b: 2 } }), no).rules).toEqual([]);
  });
  it('D2 is not evaluated for an ip sample', () => {
    expect(evaluateDenials(sample('ip', { 'permission-denied': { a: 3, b: 3 } }), no).rules).toEqual([]);
  });
  it('D3: 19 not-found none, 20 fires, for uid and ip', () => {
    expect(evaluateDenials(sample('uid', { 'not-found': { a: 19 } }), no).rules).toEqual([]);
    expect(evaluateDenials(sample('uid', { 'not-found': { a: 10, b: 10 } }), no).rules).toEqual(['notFoundProbe']);
    expect(evaluateDenials(sample('ip', { 'not-found': { a: 20 } }), no).score).toBe(50);
  });
  it('D4: unauthenticated only for ip', () => {
    expect(evaluateDenials(sample('uid', { unauthenticated: { a: 20 } }), no).rules).toEqual([]);
    const r = evaluateDenials(sample('ip', { unauthenticated: { a: 20 } }), no);
    expect(r.rules).toEqual(['unauthBurst']);
    expect(r.score).toBe(40);
  });
  it('D5 alone on an empty result is none', () => {
    const r = evaluateDenials(sample('uid', {}, true), { suspicious: true });
    expect(r.rules).toEqual([]);
    expect(r.score).toBe(0);
  });
  it('D6 adds to D3', () => {
    const r = evaluateDenials(sample('uid', { 'not-found': { a: 20 } }, true), no);
    expect(r.rules).toEqual(['notFoundProbe', 'deniedImpersonated']);
    expect(r.score).toBe(70);
  });
  it('D5 + D6 add to a fired rule', () => {
    const r = evaluateDenials(sample('uid', { 'not-found': { a: 20 } }, true), { suspicious: true });
    expect(r.rules).toEqual(['notFoundProbe', 'deniedAfterSuspicious', 'deniedImpersonated']);
    expect(r.score).toBe(100);
    expect(r.severity).toBe('high');
  });
});

describe('evaluateAdminDenial', () => {
  it('D1 alone', () => {
    const r = evaluateAdminDenial({ suspicious: false, impersonated: false });
    expect(r.rules).toEqual(['deniedAdminCall']);
    expect(r.score).toBe(70);
  });
  it('D1 + D5 + D6', () => {
    const r = evaluateAdminDenial({ suspicious: true, impersonated: true });
    expect(r.rules).toEqual(['deniedAdminCall', 'deniedAfterSuspicious', 'deniedImpersonated']);
    expect(r.score).toBe(120);
  });
});
