import { AvatarInfo, BookingLineModel, BookingModel } from '@okr/shared-models';
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';
import { collectReceiptPayments, ReceiptPayment } from './booking-action.util';

/** One year a donor can download a receipt for. */
export interface DonorReceiptYear {
  year: number;
  totalRappen: number;
  /** true for the running year: the figure is an interim state (Zwischenstand). */
  provisional: boolean;
}

export type DonorReceiptRequest =
  | { mode: 'summary'; actionId: string }
  | { mode: 'render'; actionId: string; year: number };

export interface DonorReceiptSummary {
  years: DonorReceiptYear[];
}

export interface DonorReceiptRendered {
  url: string;
}

const ZURICH = 'Europe/Zurich';

function zurichParts(now: Date): { year: string; month: string; day: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZURICH,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** Calendar year of `now` in Europe/Zurich. */
export function currentYearZurich(now: Date): number {
  return Number(zurichParts(now).year);
}

/** Today's date in Europe/Zurich as a StoreDate (yyyymmdd). */
export function todayStoreDateZurich(now: Date): string {
  const { year, month, day } = zurichParts(now);
  return `${year}${month}${day}`;
}

/** Payments of `counterparty` onto `accountIds` across every year present in `bookings`, posted only. */
export function collectAllReceiptPayments(
  counterparty: AvatarInfo,
  accountIds: string[],
  bookings: BookingModel[],
  linesByBooking: Map<string, BookingLineModel[]>,
  accountIdByKey: Map<string, string>,
): ReceiptPayment[] {
  const years = new Set<number>();
  for (const b of bookings) {
    const y = Number((b.date ?? '').slice(0, 4));
    if (y > 0) years.add(y);
  }
  const all: ReceiptPayment[] = [];
  for (const year of [...years].sort((a, b) => a - b)) {
    all.push(...collectReceiptPayments(counterparty, year, accountIds, bookings, linesByBooking, accountIdByKey));
  }
  return all;
}

/** Yearly totals, newest first; drops years after `currentYear` and totals ≤ 0. */
export function summarizeDonorYears(payments: ReceiptPayment[], currentYear: number): DonorReceiptYear[] {
  const totals = new Map<number, number>();
  for (const p of payments) {
    const year = Number(p.date.slice(0, 4));
    totals.set(year, (totals.get(year) ?? 0) + p.amountRappen);
  }
  return [...totals.entries()]
    .filter(([year, total]) => total > 0 && year <= currentYear)
    .map(([year, totalRappen]) => ({ year, totalRappen, provisional: year === currentYear }))
    .sort((a, b) => b.year - a.year);
}

/** «Zwischenstand per dd.mm.yyyy» for the running year, else ''. */
export function provisionalNote(year: number, now: Date): string {
  if (year !== currentYearZurich(now)) return '';
  const view = convertDateFormatToString(todayStoreDateZurich(now), DateFormat.StoreDate, DateFormat.ViewDate, false);
  return `Zwischenstand per ${view}`;
}

/** One downloadable receipt shown to the donor: a year of one `generateDocument` action. */
export interface DonorReceiptEntry {
  actionId: string;
  year: number;
  totalRappen: number;
  provisional: boolean;
}

/** Outcome of a receipt download, as the host shows it. */
export type DonorReceiptDownloadResult = 'ok' | 'no-address' | 'failed';

/** Stable key of an entry ('<actionId>.<year>'), used to mark the entry being downloaded. */
export function donorReceiptKey(entry: Pick<DonorReceiptEntry, 'actionId' | 'year'>): string {
  return `${entry.actionId}.${entry.year}`;
}

/** Turns the per-action summaries into one list, newest year first (ties keep action order). */
export function toDonorReceiptEntries(summaries: { actionId: string; years: DonorReceiptYear[] }[]): DonorReceiptEntry[] {
  return summaries
    .flatMap(({ actionId, years }) => years.map((y) => ({ actionId, year: y.year, totalRappen: y.totalRappen, provisional: y.provisional })))
    .sort((a, b) => b.year - a.year);
}

/**
 * Maps a failed `getDonorReceipt` call to the download result: only a missing postal address
 * (`failed-precondition` with details `{ reason: 'no-address' }`) is something the donor can fix;
 * everything else (no person, not found, permission, network) is 'failed'.
 */
export function donorReceiptErrorResult(error: unknown): Exclude<DonorReceiptDownloadResult, 'ok'> {
  const details = (error as { details?: unknown } | null | undefined)?.details;
  const reason = (details as { reason?: unknown } | null | undefined)?.reason;
  return reason === 'no-address' ? 'no-address' : 'failed';
}
