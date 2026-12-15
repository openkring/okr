import { BankImportRowModel, BankProfileModel } from '@okr/shared-models';

import { importKeyMaterial, sha256Hex } from './import-key.util';

/** Identical rows of one file that are told apart by their occurrence index; far above anything seen. */
const MAX_OCCURRENCES = 50;

/**
 * Does the statement this row was imported from belong to the bank account of its profile?
 *
 * The row stores no IBAN, but its import key is the hash of `iban|date|amount|reference|text|occurrence`
 * with the IBAN of the FILE. Recomputing it with the IBAN of the profile only gives the same key when
 * both are the same account — this also works for rows imported before this check existed.
 * A file without an account number is hashed with the profile's IBAN, so it always counts as matching.
 *
 * A missing profile or a different currency (one IBAN, several currency accounts) is a mismatch too.
 */
export async function matchesBankAccount(row: BankImportRowModel, profile: BankProfileModel | undefined): Promise<boolean> {
  if (!profile) return false;
  if (profile.currency && row.amount.currency && profile.currency !== row.amount.currency) return false;
  const [material] = importKeyMaterial([{
    iban: profile.iban, date: row.date, amount: row.amount.amount, bankReference: row.bankReference, rawText: row.rawText,
  }]);
  const tuple = material.slice(0, material.lastIndexOf('|'));
  for (let occurrence = 0; occurrence < MAX_OCCURRENCES; occurrence++) {
    if (await sha256Hex(`${tuple}|${occurrence}`) === row.importKey) return true;
  }
  return false;
}

/** okeys of the not yet posted rows whose statement does not belong to the bank account of their profile. */
export async function findAccountMismatches(rows: BankImportRowModel[], profiles: BankProfileModel[]): Promise<Set<string>> {
  const byKey = new Map(profiles.map(p => [p.okey, p]));
  const open = rows.filter(r => r.status !== 'posted');
  const matches = await Promise.all(open.map(r => matchesBankAccount(r, byKey.get(r.bankProfileKey))));
  return new Set(open.filter((_, i) => !matches[i]).map(r => r.okey));
}
