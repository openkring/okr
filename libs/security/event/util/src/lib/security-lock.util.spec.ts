import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { formatIsoDateTime } from './security-event-list.util';
import {
  SECURITY_LOCK_WAIT_MS, securityActorLabel, securityActorOf, securityLockBanner, securityLockErrorKey, securityLockResultKey,
  securityLockStateOf, securityReportErrorKey, securityRuleLabel, securityWhenWho,
} from './security-lock.util';
import type { SecurityLockSnapshot, SecurityLockTexts } from './security-lock.util';

const SINCE = '2026-12-19T08:15:00.000Z';
const LOCK = { okey: 'lock', since: SINCE, by: 'u-1', reason: 'Viele Löschungen' };
const server = (items: SecurityLockSnapshot['items']) => ({ items, fromCache: false, failed: false });

type Bundle = { page: { lock: Record<string, string>; actor: Record<string, string> }; rule: Record<string, string> };
const bundle = (lang: string) => JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')) as Bundle;

function textsOf(lang: string): SecurityLockTexts {
  const { lock } = bundle(lang).page;
  return {
    lock_locked_by: () => lock['lockedBy'],
    lock_locked_auto: () => lock['lockedAuto'],
    lock_locked_auto_plain: () => lock['lockedAutoPlain'],
    lock_locked_plain: () => lock['lockedPlain'],
    lock_since_unknown: () => lock['sinceUnknown'],
    lock_by_operator: () => lock['byOperator'],
    lock_reason: () => lock['reason'],
    lock_open: () => lock['open'],
    lock_unknown: () => lock['unknown'],
    lock_loading: () => lock['loading'],
  };
}
const de = textsOf('de');
const ruleLabel = (id: string) => bundle('de').rule[id];
const nameOf = (uid: string) => (uid === 'u-1' ? 'Anna Muster' : '');
const banner = (snapshot: Parameters<typeof securityLockStateOf>[0]) => securityLockBanner(securityLockStateOf(snapshot, 0), de, ruleLabel, nameOf);

describe('securityLockStateOf', () => {
  const LATE = SECURITY_LOCK_WAIT_MS;
  const kindOf = (snapshot: SecurityLockSnapshot | undefined, ageMs: number) => securityLockStateOf(snapshot, ageMs).kind;

  it('waits 5 seconds for the server', () => {
    expect(SECURITY_LOCK_WAIT_MS).toBe(5000);
  });

  it.each([0, LATE, 10 * LATE])('trusts the server at any age (%i ms)', (age) => {
    expect(kindOf(server([]), age)).toBe('open');
    expect(kindOf(server([{ okey: 'other' }]), age)).toBe('open');
    expect(kindOf(server([LOCK]), age)).toBe('locked');
  });

  it('is locked for any existing doc, whatever it holds', () => {
    expect(kindOf(server([{ okey: 'lock' }]), 0)).toBe('locked');
    expect(kindOf(server([{ okey: 'lock', readOnly: false }]), 0)).toBe('locked');
  });

  it.each([[[]], [[LOCK]]])('is loading with the local copy only, and unknown after 5 seconds, never open', (items) => {
    const cached = { items, fromCache: true, failed: false };
    expect(kindOf(cached, 0)).toBe('loading');
    expect(kindOf(cached, LATE - 1)).toBe('loading');
    expect(kindOf(cached, LATE)).toBe('unknown');
  });

  it('is loading before the first answer, and unknown when none comes', () => {
    expect(kindOf(undefined, 0)).toBe('loading');
    expect(kindOf(undefined, LATE)).toBe('unknown');
  });

  it('is unknown at once after a failed read', () => {
    expect(kindOf({ items: [], fromCache: false, failed: true }, 0)).toBe('unknown');
    expect(kindOf({ items: [], fromCache: true, failed: true }, 0)).toBe('unknown');
  });
});

describe('securityActorOf', () => {
  it('tells a rule from a user', () => {
    expect(securityActorOf('auto:canary')).toEqual({ kind: 'auto', rule: 'canary' });
    expect(securityActorOf('u-1')).toEqual({ kind: 'user', uid: 'u-1' });
    expect(securityActorOf('system:raiseEvent')).toEqual({ kind: 'system' });
    expect(securityActorOf('')).toEqual({ kind: 'none' });
    expect(securityActorOf(undefined)).toEqual({ kind: 'none' });
  });
});

describe('securityActorLabel and securityRuleLabel', () => {
  const { operator, automatic } = bundle('de').page.actor ?? {};
  const texts = { actor_operator: () => operator, actor_automatic: () => automatic };
  const label = (by: string) => securityActorLabel(by, texts, ruleLabel, nameOf);

  it('names the own account and hides every other uid', () => {
    expect(label('u-1')).toBe('Anna Muster');
    expect(label('uid-9')).toBe('Betreiberkonto');
  });

  it('leaves no lone separator where nobody is named', () => {
    expect(securityWhenWho('19.12.2026 08:15', label(''))).toBe('19.12.2026 08:15');
    expect(securityWhenWho(label('uid-9'), '19.12.2026 08:15')).toBe('Betreiberkonto · 19.12.2026 08:15');
    expect(securityWhenWho(label(''), '')).toBe('');
  });

  it('labels an automatic lock with its rule, an unknown rule and a function as automatic', () => {
    expect(label('auto:massWipe')).toBe(ruleLabel('massWipe'));
    expect(label('auto:newRule')).toBe('Automatisch ausgelöst');
    expect(label('system:raiseEvent')).toBe('Automatisch ausgelöst');
    expect(label('')).toBe('');
  });

  it('never shows the key of a rule', () => {
    expect(securityRuleLabel('massWipe', texts, ruleLabel)).toBe(ruleLabel('massWipe'));
    expect(securityRuleLabel('newRule', texts, ruleLabel)).toBe('Automatisch ausgelöst');
  });
});

describe('securityLockBanner', () => {
  it('names the time, the person and the reason of a lock, and offers to unlock', () => {
    expect(banner(server([LOCK]))).toEqual({
      tone: 'danger', text: `Nur-Lesen-Modus seit ${formatIsoDateTime(SINCE)}, gesetzt von Anna Muster.`, reason: 'Grund: Viele Löschungen',
      canLock: false, canUnlock: true,
    });
  });

  it('never shows a raw uid', () => {
    const b = banner(server([{ ...LOCK, by: 'uid-9' }]));
    expect(b.text).not.toContain('uid-9');
    expect(b.text).toContain(de.lock_by_operator());
  });

  it('shows an automatic lock with the label of its rule, and no raw rule id, also not from the stored reason', () => {
    const b = banner(server([{ ...LOCK, by: 'auto:massWipe', reason: 'Automatische Sperre durch die Regel massWipe' }]));
    expect(b.text).toContain('automatisch');
    expect(b.text).toContain(ruleLabel('massWipe'));
    expect(`${b.text} ${b.reason}`).not.toContain('massWipe');
  });

  it('does not show the id of a rule it does not know', () => {
    const b = banner(server([{ ...LOCK, by: 'auto:newRule', reason: 'newRule' }]));
    expect(b.text).toContain('automatisch');
    expect(`${b.text} ${b.reason}`).not.toContain('newRule');
  });

  it('copes with a lock doc without fields', () => {
    const b = banner(server([{ okey: 'lock' }]));
    expect(b).toMatchObject({ tone: 'danger', reason: '', canUnlock: true });
    expect(b.text).not.toMatch(/[{}]|undefined/);
  });

  it('says that writing is open, and offers to lock', () => {
    expect(banner(server([]))).toEqual({ tone: '', text: de.lock_open(), reason: '', canLock: true, canUnlock: false });
  });

  it('warns when the state is unknown, and offers both', () => {
    expect(banner({ items: [], fromCache: false, failed: true }))
      .toEqual({ tone: 'warning', text: de.lock_unknown(), reason: '', canLock: true, canUnlock: true });
  });

  it.each(['de', 'en', 'fr', 'es', 'it'])('%s has every banner text with its placeholders', (lang) => {
    const t = textsOf(lang);
    for (const text of Object.values(t)) expect(text()?.trim()).toBeTruthy();
    expect(t.lock_locked_by()).toMatch(/\{since\}.*\{by\}/);
    expect(t.lock_locked_auto()).toMatch(/\{since\}.*\{rule\}/);
    expect(t.lock_locked_auto_plain()).toContain('{since}');
    expect(t.lock_locked_plain()).toContain('{since}');
    expect(t.lock_reason()).toContain('{reason}');
  });
});

describe('result and error keys', () => {
  it('says so when nothing changed', () => {
    expect(securityLockResultKey(true, true)).toBe('lock_result_locked');
    expect(securityLockResultKey(false, true)).toBe('lock_result_unlocked');
    expect(securityLockResultKey(true, false)).toBe('lock_result_already_locked');
    expect(securityLockResultKey(false, false)).toBe('lock_result_already_open');
  });

  it('maps the errors of the lock', () => {
    expect(securityLockErrorKey({ code: 'functions/permission-denied' })).toBe('result_denied');
    expect(securityLockErrorKey({ code: 'functions/internal' })).toBe('result_failed');
    expect(securityLockErrorKey(undefined)).toBe('result_failed');
  });

  it('maps the errors of the report', () => {
    expect(securityReportErrorKey({ code: 'functions/permission-denied' })).toBe('result_denied');
    expect(securityReportErrorKey({ code: 'functions/not-found' })).toBe('result_not_found');
    expect(securityReportErrorKey({ code: 'functions/deadline-exceeded' })).toBe('report_timeout');
    expect(securityReportErrorKey({ code: 'functions/internal' })).toBe('report_failed');
    expect(securityReportErrorKey(new Error('x'))).toBe('report_failed');
  });
});
