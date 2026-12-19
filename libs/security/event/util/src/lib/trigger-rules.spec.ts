import { describe, expect, it } from 'vitest';
import {
  IBAN_PAYMENT_WINDOW_MS, MASS_DELETE_MIN, MASS_MAILING_MIN, TRIGGER_RULE_IDS, TRIGGER_RULE_SCORES, VAULT_FAIL_MIN,
  evaluateDeleteRules, evaluateMailingRules, evaluatePaymentRules, evaluatePersistenceRules, evaluateVaultRules,
} from './trigger-rules';

describe('constants', () => {
  it('scores', () => {
    expect(TRIGGER_RULE_SCORES).toEqual({
      ibanThenPayment: 80, paymentNewHolder: 40, accountingBackend: 60, mailAfterSuspicious: 80, firstMassMailing: 20,
      massDelete: 60, credentialMinted: 40, matrixNewNet: 30, vaultProbe: 60, operatorAccountOff: 90,
    });
  });
  it('lists each rule id once', () => {
    expect(new Set(TRIGGER_RULE_IDS).size).toBe(TRIGGER_RULE_IDS.length);
    expect(TRIGGER_RULE_IDS).toHaveLength(10);
  });
  it('thresholds', () => {
    expect([MASS_MAILING_MIN, MASS_DELETE_MIN, VAULT_FAIL_MIN]).toEqual([50, 20, 3]);
    expect(IBAN_PAYMENT_WINDOW_MS).toBe(604800000);
  });
});

describe('evaluatePaymentRules', () => {
  const base = { changedIbanPaid: false, firstReleaseByHolder: false, booksHaveOtherHolder: false };
  it('F1 fires ibanThenPayment', () => {
    const r = evaluatePaymentRules({ ...base, changedIbanPaid: true });
    expect(r.rules).toEqual(['ibanThenPayment']);
    expect(r.score).toBe(80);
    expect(r.severity).toBe('medium');
  });
  it('F2 fires for a new holder when the books have another one', () => {
    expect(evaluatePaymentRules({ ...base, firstReleaseByHolder: true, booksHaveOtherHolder: true }).rules).toEqual(['paymentNewHolder']);
  });
  it('F2 does not fire for the very first holder of the books', () => {
    const r = evaluatePaymentRules({ ...base, firstReleaseByHolder: true });
    expect(r.rules).toEqual([]);
    expect(r.score).toBe(0);
  });
  it('sums F1 and F2', () => {
    const r = evaluatePaymentRules({ changedIbanPaid: true, firstReleaseByHolder: true, booksHaveOtherHolder: true });
    expect(r.rules).toEqual(['ibanThenPayment', 'paymentNewHolder']);
    expect(r.score).toBe(120);
  });
});

describe('evaluateMailingRules', () => {
  it('M1 fires with 50 recipients and a takeover', () => {
    const r = evaluateMailingRules({ recipients: 50, takeoverWithin24h: true, massMailingIn90d: true });
    expect(r.rules).toEqual(['mailAfterSuspicious']);
    expect(r.score).toBe(80);
  });
  it('49 recipients fire nothing at all', () => {
    const r = evaluateMailingRules({ recipients: 49, takeoverWithin24h: true, massMailingIn90d: false });
    expect(r).toEqual({ rules: [], score: 0, severity: 'info' });
  });
  it('M2 fires firstMassMailing as info', () => {
    const r = evaluateMailingRules({ recipients: 50, takeoverWithin24h: false, massMailingIn90d: false });
    expect(r.rules).toEqual(['firstMassMailing']);
    expect(r.score).toBe(20);
    expect(r.severity).toBe('info');
  });
  it('a routine mass mailing fires nothing', () => {
    expect(evaluateMailingRules({ recipients: 200, takeoverWithin24h: false, massMailingIn90d: true }).rules).toEqual([]);
  });
});

describe('evaluateDeleteRules', () => {
  it('X1 fires at 20 deletes, not at 19', () => {
    const r = evaluateDeleteRules({ deletesLastHour: 20 });
    expect(r.rules).toEqual(['massDelete']);
    expect(r.score).toBe(60);
    expect(evaluateDeleteRules({ deletesLastHour: 19 }).rules).toEqual([]);
  });
});

describe('evaluateVaultRules', () => {
  it('V1 fires at 3 failures, not at 2', () => {
    const r = evaluateVaultRules({ failuresLast15Min: 3 });
    expect(r.rules).toEqual(['vaultProbe']);
    expect(r.score).toBe(60);
    expect(evaluateVaultRules({ failuresLast15Min: 2 }).rules).toEqual([]);
  });
});

describe('evaluatePersistenceRules', () => {
  it('I1 carddav and calendarFeed always fire credentialMinted', () => {
    for (const kind of ['carddav', 'calendarFeed'] as const) {
      for (const newNetwork of [true, false]) {
        const r = evaluatePersistenceRules({ kind, newNetwork });
        expect(r.rules).toEqual(['credentialMinted']);
        expect(r.score).toBe(40);
      }
    }
  });
  it('I3 matrix fires matrixNewNet only with a new network', () => {
    const r = evaluatePersistenceRules({ kind: 'matrix', newNetwork: true });
    expect(r.rules).toEqual(['matrixNewNet']);
    expect(r.score).toBe(30);
    expect(evaluatePersistenceRules({ kind: 'matrix', newNetwork: false })).toEqual({ rules: [], score: 0, severity: 'info' });
  });
});
