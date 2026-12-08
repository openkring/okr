import { describe, expect, it, vi } from 'vitest';
import * as utilCore from '@okr/shared-util-core';
import { AvatarInfo, BookingLineModel, BookingModel } from '@okr/shared-models';
import { ReceiptPayment } from './booking-action.util';
import { collectAllReceiptPayments, currentYearZurich, donorReceiptErrorResult, donorReceiptKey, provisionalNote, summarizeDonorYears, toDonorReceiptEntries, todayStoreDateZurich } from './donor-receipt.util';

// See booking-action.util.spec.ts: the util-core barrel pulls in @angular/common.
vi.mock('@okr/shared-util-core', async () => {
  const actual = await vi.importActual<typeof utilCore>('@okr/shared-util-core');
  return { ...actual };
});
vi.mock('@angular/common', () => ({ isPlatformBrowser: vi.fn(() => true) }));

describe('currentYearZurich / todayStoreDateZurich', () => {
  it('rolls over to the new year in Zurich before UTC does', () => {
    expect(currentYearZurich(new Date('2026-12-31T23:30:00Z'))).toBe(2027);
    expect(currentYearZurich(new Date('2026-12-31T22:30:00Z'))).toBe(2026);
  });
  it('returns the Zurich date as yyyymmdd', () => {
    expect(todayStoreDateZurich(new Date('2026-12-08T10:00:00Z'))).toBe('20261208');
    expect(todayStoreDateZurich(new Date('2026-12-31T23:30:00Z'))).toBe('20270101');
  });
});

describe('summarizeDonorYears', () => {
  const p = (date: string, accountId: string, amountRappen: number): ReceiptPayment => ({ date, accountId, amountRappen });
  it('groups by year, sums, marks the current year provisional, sorts descending', () => {
    expect(
      summarizeDonorYears([p('20250315', '3401', 5000), p('20251110', '3407', 10000), p('20260220', '3407', 2000)], 2026),
    ).toEqual([
      { year: 2026, totalRappen: 2000, provisional: true },
      { year: 2025, totalRappen: 15000, provisional: false },
    ]);
  });
  it('returns [] for no payments', () => {
    expect(summarizeDonorYears([], 2026)).toEqual([]);
  });
  it('drops future years and non-positive totals', () => {
    expect(summarizeDonorYears([p('20270101', '3407', 100), p('20250101', '3407', 0)], 2026)).toEqual([]);
  });
});

describe('collectAllReceiptPayments', () => {
  const ACCOUNT_IDS = new Map([['k3401', '3401'], ['k3407', '3407']]);
  const ANNA = { key: 'anna', modelType: 'person' } as AvatarInfo;
  const BEN = { key: 'ben', modelType: 'person' } as AvatarInfo;
  function booking(okey: string, date: string, cp: AvatarInfo, status = 'posted'): BookingModel {
    const b = new BookingModel('scs', 'gss');
    b.okey = okey; b.date = date; b.counterparty = cp; b.status = status as BookingModel['status'];
    return b;
  }
  function line(bookingKey: string, accountKey: string, credit = 0, debit = 0): BookingLineModel {
    const l = new BookingLineModel('scs', 'gss');
    l.bookingKey = bookingKey; l.accountKey = accountKey;
    if (credit) l.creditAmount = { amount: credit, currency: 'CHF', periodicity: 'one-time' } as BookingLineModel['creditAmount'];
    if (debit) l.debitAmount = { amount: debit, currency: 'CHF', periodicity: 'one-time' } as BookingLineModel['debitAmount'];
    return l;
  }
  const bookings = [
    booking('a24', '20240510', ANNA),
    booking('a25', '20250610', ANNA),
    booking('rev', '20250710', ANNA, 'forReview'),
    booking('rv', '20250810', ANNA),
    booking('ben', '20250910', BEN),
  ];
  const lines = new Map<string, BookingLineModel[]>([
    ['a24', [line('a24', 'k3407', 1000)]],
    ['a25', [line('a25', 'k3401', 2000)]],
    ['rev', [line('rev', 'k3407', 3000)]],
    ['rv', [line('rv', 'k3407', 0, 4000)]],
    ['ben', [line('ben', 'k3407', 5000)]],
  ]);
  it('unions all years, posted only, skipping reversals and other parties', () => {
    expect(collectAllReceiptPayments(ANNA, ['3401', '3407'], bookings, lines, ACCOUNT_IDS)).toEqual([
      { date: '20240510', accountId: '3407', amountRappen: 1000 },
      { date: '20250610', accountId: '3401', amountRappen: 2000 },
    ]);
  });
});

describe('provisionalNote', () => {
  const now = new Date('2026-12-08T10:00:00Z');
  it('is set for the current year only', () => {
    expect(provisionalNote(2026, now)).toBe('Zwischenstand per 08.12.2026');
    expect(provisionalNote(2025, now)).toBe('');
  });
});

describe('donorReceiptKey', () => {
  it('joins action id and year', () => {
    expect(donorReceiptKey({ actionId: 'gss-spende-receipt', year: 2025 })).toBe('gss-spende-receipt.2025');
  });
});

describe('toDonorReceiptEntries', () => {
  it('flattens the summaries and sorts newest year first', () => {
    const entries = toDonorReceiptEntries([
      { actionId: 'a', years: [{ year: 2024, totalRappen: 100, provisional: false }, { year: 2026, totalRappen: 50, provisional: true }] },
      { actionId: 'b', years: [{ year: 2025, totalRappen: 200, provisional: false }] },
    ]);
    expect(entries.map((e) => `${e.actionId}.${e.year}`)).toEqual(['a.2026', 'b.2025', 'a.2024']);
    expect(entries[0]).toEqual({ actionId: 'a', year: 2026, totalRappen: 50, provisional: true });
  });
  it('returns [] for no summaries', () => {
    expect(toDonorReceiptEntries([])).toEqual([]);
  });
});

describe('donorReceiptErrorResult', () => {
  it('maps a missing address to no-address', () => {
    expect(donorReceiptErrorResult({ code: 'functions/failed-precondition', details: { reason: 'no-address' } })).toBe('no-address');
  });
  it('maps a missing person to failed', () => {
    expect(donorReceiptErrorResult({ code: 'functions/failed-precondition', details: { reason: 'no-person' } })).toBe('failed');
  });
  it('maps anything else to failed', () => {
    expect(donorReceiptErrorResult({ code: 'functions/not-found' })).toBe('failed');
    expect(donorReceiptErrorResult(new Error('network'))).toBe('failed');
    expect(donorReceiptErrorResult(undefined)).toBe('failed');
    expect(donorReceiptErrorResult(null)).toBe('failed');
  });
});
