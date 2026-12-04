import { describe, expect, it } from 'vitest';
import { PFX, VAULT_I18N_KEYS } from './vault-i18n';

describe('vault util', () => {
  it('loads', () => expect(true).toBe(true));
  it('keys use the lib-path scope prefix', () => {
    expect(PFX).toBe('@security/vault/feature.');
    expect(VAULT_I18N_KEYS.title).toBe('@security/vault/feature.title');
  });
});
