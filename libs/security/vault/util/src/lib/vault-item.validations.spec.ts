import { describe, expect, it } from 'vitest';

import { VAULT_FILE_PLAINTEXT_MAX_BYTES } from './vault/files';
import {
  cardNumberLooksWrong, isLuhnValid, newVaultItemFormModel, VAULT_CUSTOM_LABEL_LENGTH, VAULT_MAX_CUSTOM_FIELDS, VAULT_TITLE_LENGTH, vaultItemValidations, type VaultItemFormModel,
} from './vault-item.validations';
import { PFX } from './vault-i18n';
import { kitCheckMatches, newVaultSetupFormModel, pickKitPositions, vaultSetupValidations, type VaultSetupFormModel } from './vault-setup.validations';

const CODE = 'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY-Z';
const item = (patch: Partial<VaultItemFormModel> = {}): VaultItemFormModel => ({ ...newVaultItemFormModel('login'), title: 'Bank', ...patch });
const setup = (patch: Partial<VaultSetupFormModel> = {}): VaultSetupFormModel => ({
  ...newVaultSetupFormModel(CODE),
  promiseAccepted: true,
  password: 'Ruder-Boot-2026-Seeclub',
  password2: 'Ruder-Boot-2026-Seeclub',
  ...patch,
});

describe('vaultItemValidations', () => {
  it('requires a title of at most 200 characters', () => {
    expect(vaultItemValidations(item({ title: '' })).hasErrors('title')).toBe(true);
    expect(vaultItemValidations(item({ title: 'x'.repeat(VAULT_TITLE_LENGTH) })).hasErrors('title')).toBe(false);
    expect(vaultItemValidations(item({ title: 'x'.repeat(VAULT_TITLE_LENGTH + 1) })).hasErrors('title')).toBe(true);
    expect(vaultItemValidations(item()).isValid()).toBe(true);
  });

  it('custom fields: at most 20, label required (friendly message) and at most 40 characters', () => {
    const c = (label: string) => ({ label, value: 'v', concealed: false });
    const empty = vaultItemValidations(item({ custom: [c('  ')] }));
    expect(empty.getErrors('custom.0.label')).toEqual([PFX + 'validation.customLabelRequired']);
    expect(vaultItemValidations(item({ custom: [c('PIN')] })).isValid()).toBe(true);
    expect(vaultItemValidations(item({ custom: [c('x'.repeat(VAULT_CUSTOM_LABEL_LENGTH + 1))] })).hasErrors('custom.0.label')).toBe(true);
    const many = (n: number) => Array.from({ length: n }, (_, i) => c(`f${i}`));
    expect(vaultItemValidations(item({ custom: many(VAULT_MAX_CUSTOM_FIELDS) })).hasErrors('custom')).toBe(false);
    expect(vaultItemValidations(item({ custom: many(VAULT_MAX_CUSTOM_FIELDS + 1) })).hasErrors('custom')).toBe(true);
  });

  it('checks a credit-card number with Luhn only as a warning, never as an error', () => {
    const bad = item({ ...newVaultItemFormModel('creditCard'), title: 'Visa', fields: { number: '4111 1111 1111 1112' } });
    const r = vaultItemValidations(bad);
    expect(r.hasErrors('fields.number')).toBe(false);
    expect(r.hasWarnings('fields.number')).toBe(true);
    expect(r.isValid()).toBe(true);
    const good = vaultItemValidations({ ...bad, fields: { number: '4111 1111 1111 1111' } });
    expect(good.hasWarnings('fields.number')).toBe(false);
  });

  it('isLuhnValid / cardNumberLooksWrong', () => {
    expect(isLuhnValid('4111111111111111')).toBe(true);
    expect(isLuhnValid('4111-1111-1111-1112')).toBe(false);
    expect(isLuhnValid('abc')).toBe(false);
    expect(cardNumberLooksWrong('')).toBe(false);
    expect(cardNumberLooksWrong('1234')).toBe(true);
  });

  it('refuses a document over the 25 MB cap before any encryption', () => {
    const doc = item({ ...newVaultItemFormModel('document'), title: 'Vertrag' });
    const tooBig = { size: VAULT_FILE_PLAINTEXT_MAX_BYTES + 1, name: 'x.pdf', type: 'application/pdf' } as File;
    expect(vaultItemValidations({ ...doc, upload: tooBig }).hasErrors('file')).toBe(true);
    const fits = { size: VAULT_FILE_PLAINTEXT_MAX_BYTES, name: 'x.pdf', type: 'application/pdf' } as File;
    expect(vaultItemValidations({ ...doc, upload: fits }).hasErrors('file')).toBe(false);
    // the suite is synchronous and only reads `upload.size`: the file's bytes are never touched
  });

  it('requires a file for a document, but not for other types', () => {
    const doc = item({ ...newVaultItemFormModel('document'), title: 'Vertrag' });
    expect(vaultItemValidations(doc).hasErrors('file')).toBe(true);
    expect(vaultItemValidations({ ...doc, file: { fileId: 'f', name: 'a', mimeType: 'x', size: 1, dek: 'd' } }).hasErrors('file')).toBe(false);
    expect(vaultItemValidations(item()).hasErrors('file')).toBe(false);
  });
});

describe('vaultSetupValidations', () => {
  it('requires the recovery promise to be confirmed', () => {
    expect(vaultSetupValidations(setup({ promiseAccepted: false })).hasErrors('promiseAccepted')).toBe(true);
    expect(vaultSetupValidations(setup()).hasErrors('promiseAccepted')).toBe(false);
  });

  it('refuses a vault password shorter than 12 characters', () => {
    const r = vaultSetupValidations(setup({ step: 'password', password: 'Kurz-2026!', password2: 'Kurz-2026!' }));
    expect(r.hasErrors('password')).toBe(true);
    expect(vaultSetupValidations(setup({ step: 'password' })).hasErrors('password')).toBe(false);
  });

  it('refuses a long but weak password and a mismatching repeat', () => {
    expect(vaultSetupValidations(setup({ step: 'password', password: 'aaaaaaaaaaaaaa', password2: 'aaaaaaaaaaaaaa' })).hasErrors('password')).toBe(true);
    expect(vaultSetupValidations(setup({ step: 'password', password2: 'other' })).hasErrors('password2')).toBe(true);
  });

  it('does not check the password before its step', () => {
    expect(vaultSetupValidations(setup({ step: 'promise', password: '' })).hasErrors('password')).toBe(false);
  });

  it('asks for 4 distinct random positions of the 26-character kit', () => {
    const p = pickKitPositions();
    expect(p).toHaveLength(4);
    expect(new Set(p).size).toBe(4);
    expect(p.every((i) => i >= 0 && i < 26)).toBe(true);
    expect([...p].sort((a, b) => a - b)).toEqual(p);
  });

  it('kit check passes on the right characters and fails on a mismatch', () => {
    const positions = [0, 7, 15, 25];
    expect(kitCheckMatches(CODE, positions, ['a', 'H', 'P', 'Z'])).toBe(true);
    expect(kitCheckMatches(CODE, positions, ['A', 'H', 'P', 'Y'])).toBe(false);
    expect(vaultSetupValidations(setup({ step: 'check', kitPositions: positions, kitAnswer: ['A', 'H', 'P', 'Z'] })).hasErrors('kitAnswer')).toBe(false);
    expect(vaultSetupValidations(setup({ step: 'check', kitPositions: positions, kitAnswer: ['A', 'H', 'Q', 'Z'] })).hasErrors('kitAnswer')).toBe(true);
    // not checked before the check step
    expect(vaultSetupValidations(setup({ step: 'kit', kitPositions: positions, kitAnswer: ['', '', '', ''] })).hasErrors('kitAnswer')).toBe(false);
  });
});
