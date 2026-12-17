import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BURST_RULE_IDS } from './burst-rules';
import { SECURITY_EVENT_I18N_FLAT_KEYS, SECURITY_EVENT_I18N_KEYS } from './security-event-i18n';
import { SESSION_RULE_IDS } from './security-rules';

const LANGS = ['de', 'en', 'fr', 'es', 'it'];

describe('security rule labels', () => {
  const ids = [...SESSION_RULE_IDS, ...BURST_RULE_IDS];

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

  it('keeps the burst ids out of the session rule list', () => {
    for (const id of BURST_RULE_IDS) expect(SESSION_RULE_IDS as readonly string[]).not.toContain(id);
  });

  it.each(LANGS)('%s has a non-empty label for every rule', (lang) => {
    const bundle = JSON.parse(readFileSync(join(__dirname, '..', 'i18n', `${lang}.json`), 'utf8')) as { rule: Record<string, string> };
    for (const id of ids) expect(bundle.rule[id]?.trim(), `${lang}.rule.${id}`).toBeTruthy();
  });
});
