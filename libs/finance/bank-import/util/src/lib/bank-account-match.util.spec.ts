import { describe, expect, it } from 'vitest';

import { BankImportRowModel, BankProfileModel, MoneyModel } from '@okr/shared-models';

import { findAccountMismatches, matchesBankAccount } from './bank-account-match.util';
import { computeImportKeys } from './import-key.util';

const IBAN = 'CH9300762011623852957';

function profile(p: Partial<BankProfileModel> = {}): BankProfileModel {
  return { ...new BankProfileModel('t1', 'acc1'), okey: 'bp1', iban: IBAN, ...p };
}

/** `count` identical rows of a file that carries the account number `iban` */
async function rowsOf(iban: string, count = 1, p: Partial<BankImportRowModel> = {}): Promise<BankImportRowModel[]> {
  const input = { iban, date: '20261201', amount: -12975, bankReference: 'R1', rawText: 'Kauf  Bexio AG' };
  const keys = await computeImportKeys(Array.from({ length: count }, () => input));
  return keys.map(key => ({
    ...new BankImportRowModel('t1', 'acc1'), okey: key, importKey: key, bankProfileKey: 'bp1', date: input.date,
    amount: new MoneyModel(input.amount, 'CHF'), bankReference: input.bankReference, rawText: input.rawText, ...p,
  }));
}

describe('matchesBankAccount', () => {
  it('accepts a row whose file carries the IBAN of the profile', async () => {
    const [row] = await rowsOf(IBAN);
    expect(await matchesBankAccount(row, profile())).toBe(true);
  });
  it('accepts every one of several identical rows', async () => {
    const rows = await rowsOf(IBAN, 3);
    expect(await Promise.all(rows.map(r => matchesBankAccount(r, profile())))).toEqual([true, true, true]);
  });
  it('rejects a row from a file of another account', async () => {
    const [row] = await rowsOf('CH5604835012345678009');
    expect(await matchesBankAccount(row, profile())).toBe(false);
  });
  it('rejects another currency and a missing profile', async () => {
    const [row] = await rowsOf(IBAN);
    expect(await matchesBankAccount(row, profile({ currency: 'EUR' }))).toBe(false);
    expect(await matchesBankAccount(row, undefined)).toBe(false);
  });
  it('is not affected by an assignment', async () => {
    const [row] = await rowsOf(IBAN, 1, { title: 'Software', accountKey: 'a1', status: 'mapped' });
    expect(await matchesBankAccount(row, profile())).toBe(true);
  });
});

describe('findAccountMismatches', () => {
  it('returns the open rows that do not match and leaves posted ones out', async () => {
    const [good] = await rowsOf(IBAN);
    const [bad] = await rowsOf('CH5604835012345678009');
    const [posted] = await rowsOf('CH2109000000100013997', 1, { status: 'posted' });
    expect([...await findAccountMismatches([good, bad, posted], [profile()])]).toEqual([bad.okey]);
  });
});
