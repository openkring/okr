import { describe, expect, it } from 'vitest';
import { SECTION_I18N_KEYS } from './section-i18n';
import { SECTION_STORE_I18N_KEYS } from './section-store-i18n';

describe('SECTION_STORE_I18N_KEYS', () => {
  it('is a subset of SECTION_I18N_KEYS with the same keys', () => {
    for (const [name, key] of Object.entries(SECTION_STORE_I18N_KEYS)) {
      expect(SECTION_I18N_KEYS[name as keyof typeof SECTION_I18N_KEYS], name).toBe(key);
    }
  });
});
