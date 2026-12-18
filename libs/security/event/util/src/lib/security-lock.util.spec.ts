import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { formatIsoDateTime } from './security-event-list.util';
import {
  securityActorOf, securityLockBanner, securityLockErrorKey, securityLockResultKey, securityLockStateOf, securityReportErrorKey,
} from './security-lock.util';
import type { SecurityLockSnapshot, SecurityLockTexts } from './security-lock.util';

const SINCE = '2026-12-19T08:15:00.000Z';
const LOCK = { okey: 'lock', since: SINCE, by: 'u-1', reason: 'Viele Löschungen' };
const server = (items: SecurityLockSnapshot['items']) => ({ items, fromCache: false, failed: false });

type Bundle = { page: { lock: Record<string, string> }; rule: Record<string, string> };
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
const banner = (snapshot: Parameters<typeof securityLockStateOf>[0]) => securityLockBanner(securityLockStateOf(snapshot), de, ruleLabel, nameOf);

describe('securityLockStateOf', () => {
  it('is open only when the server says that the doc is missing', () => {
    expect(securityLockStateOf(server([])).kind).toBe('open');
    expect(securityLockStateOf(server([{ okey: 'other' }])).kind).toBe('open');
  });

  it('is locked for any existing doc, whatever it holds', () => {
    expect(securityLockStateOf(server([LOCK])).kind).toBe('locked');
    expect(securityLockStateOf(server([{ okey: 'lock' }])).kind).toBe('locked');
    expect(securityLockStateOf(server([{ okey: 'lock', readOnly: false }])).kind).toBe('locked');
  });

  it('is unknown, never open, after a failed read or with the local copy only', () => {
    expect(securityLockStateOf({ items: [], fromCache: false, failed: true }).kind).toBe('unknown');
    expect(securityLockStateOf({ items: [], fromCache: true, failed: false }).kind).toBe('unknown');
    expect(securityLockStateOf({ items: [LOCK], fromCache: true, failed: false }).kind).toBe('unknown');
  });

  it('is loading before the first answer', () => {
    expect(securityLockStateOf(undefined).kind).toBe('loading');
  });
});

describe('securityActorOf', () => {
  it('tells a rule from a user', () => {
    expect(securityActorOf('auto:canary')).toEqual({ kind: 'auto', rule: 'canary' });
    expect(securityActorOf('u-1')).toEqual({ kind: 'user', uid: 'u-1' });
    expect(securityActorOf('')).toEqual({ kind: 'none' });
    expect(securityActorOf(undefined)).toEqual({ kind: 'none' });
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
