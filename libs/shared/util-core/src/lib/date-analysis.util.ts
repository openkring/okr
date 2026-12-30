import { AddressModel } from '@okr/shared-models';

import { isRenderableStoreDate } from './date.util';

/** One entry of a «Datumsanalyse»: a person or an org with the date to look at. */
export interface DateAnalysisRow {
  /** unique within one selection */
  id: string;
  /** '<modelType>.<okey>' */
  avatarKey: string;
  /** '' for an org */
  firstName: string;
  /** the last name of a person or the name of an org */
  name: string;
  /** StoreDate; may be empty or partial, see `filterByDateRange` */
  date: string;
}

export interface DateAnalysisResult {
  rows: DateAnalysisRow[];
  /** entries that belong to the selection but have no complete date (missing, or only a part is known) */
  withoutDate: number;
}

export type DateAnalysisSortField = 'firstName' | 'name' | 'date';

/** The entries whose date lies between `from` and `to` (StoreDates, both included). A partial date is never read as a day. */
export function filterByDateRange(candidates: DateAnalysisRow[], from: string, to: string): DateAnalysisResult {
  const dated = candidates.filter(row => isRenderableStoreDate(row.date));
  return {
    rows: dated.filter(row => row.date >= from && row.date <= to),
    withoutDate: candidates.length - dated.length,
  };
}

/** A sorted copy; equal values follow the name, then the first name (always ascending). */
export function sortDateAnalysis(rows: DateAnalysisRow[], field: DateAnalysisSortField, ascending: boolean): DateAnalysisRow[] {
  const direction = ascending ? 1 : -1;
  const compare = (a: string, b: string): number => (a ?? '').localeCompare(b ?? '', 'de', { sensitivity: 'base' });
  return [...rows].sort((a, b) => direction * compare(a[field], b[field])
    || compare(a.name, b.name) || compare(a.firstName, b.firstName));
}

/**
 * The complete dates of birth or death by person key, from the address rows of that channel. A partial date (only the
 * year is known) is left out: it must never be read as a day.
 */
export function vaultDatesByPerson(addresses: AddressModel[], channel: 'dob' | 'dod'): Map<string, string> {
  const dates = new Map<string, string>();
  for (const a of addresses) {
    if (a.addressChannel !== channel || !a.parentKey?.startsWith('person.') || !isRenderableStoreDate(a[channel])) continue;
    dates.set(a.parentKey.substring('person.'.length), a[channel]);
  }
  return dates;
}
