import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BURST_RULE_IDS } from './burst-rules';
import { HEALTH_RULE_IDS, HEALTH_RULE_SCORE } from './health-rules';
import { SECURITY_EVENT_I18N_FLAT_KEYS, SECURITY_EVENT_I18N_KEYS, SECURITY_EVENT_TYPES, SECURITY_RULE_LABEL_IDS } from './security-event-i18n';
import { SESSION_RULE_IDS } from './security-rules';

const LANGS = ['de', 'en', 'fr', 'es', 'it'];

describe('security rule labels', () => {
  const ids = [...SESSION_RULE_IDS, ...BURST_RULE_IDS, ...HEALTH_RULE_IDS];

  it('has a key for every session and burst rule, in the flat key list too', () => {
    for (const id of ids) {
      const key = (SECURITY_EVENT_I18N_KEYS.rule as Record<string, string>)[id];
      expect(key, id).toBe(`@security/event/util.rule.${id}`);
      expect(SECURITY_EVENT_I18N_FLAT_KEYS).toContain(key);
    }
  });

  it('includes the password reset and dormant account rules', () => {
    expect(SECURITY_EVENT_I18N_KEYS.rule).toMatchObject({
      pwReset: '@security/event/util.rule.pwReset', dormant: '@security/event/util.rule.dormant',
    });
  });

  it('has the watchdog type and its three rules, scored 90', () => {
    expect(HEALTH_RULE_IDS).toEqual(['sweepDown', 'pushFailed', 'overload']);
    expect(HEALTH_RULE_SCORE).toBe(90);
    expect(SECURITY_EVENT_I18N_KEYS.type.detectionDown).toBe('@security/event/util.type.detectionDown');
    for (const lang of LANGS) {
      const bundle = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')) as { type: Record<string, string> };
      expect(bundle.type['detectionDown']?.trim(), lang).toBeTruthy();
    }
  });

  it('keeps the burst ids out of the session rule list', () => {
    for (const id of BURST_RULE_IDS) expect(SESSION_RULE_IDS as readonly string[]).not.toContain(id);
  });

  it.each(LANGS)('%s has a non-empty label for every rule', (lang) => {
    const bundle = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')) as { rule: Record<string, string> };
    for (const id of ids) expect(bundle.rule[id]?.trim(), `${lang}.rule.${id}`).toBeTruthy();
  });

  it.each(LANGS)('%s labels every event type and rule id (incl. activity and trigger rules)', (lang) => {
    const bundle = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')) as { type: Record<string, string>; rule: Record<string, string> };
    for (const t of SECURITY_EVENT_TYPES) expect(bundle.type[t]?.trim(), `${lang}.type.${t}`).toBeTruthy();
    for (const id of SECURITY_RULE_LABEL_IDS) expect(bundle.rule[id]?.trim(), `${lang}.rule.${id}`).toBeTruthy();
    for (const t of ['paymentFraud', 'massMailing', 'massDelete', 'persistence', 'vaultProbe']) expect(SECURITY_EVENT_TYPES as readonly string[]).toContain(t);
    for (const id of ['exportBurst', 'vaultProbe', 'securityConfig']) expect(SECURITY_RULE_LABEL_IDS as readonly string[]).toContain(id);
  });

  it.each(LANGS)('%s labels massWipe without naming one person (it also covers project-wide and bulk deletes)', (lang) => {
    const bundle = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')) as { rule: Record<string, string> };
    expect(bundle.rule['massWipe']).not.toMatch(/person/i);
  });
});
