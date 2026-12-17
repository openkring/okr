import { describe, expect, it } from 'vitest';
import { parseSnbCsv, snbFromMonth } from './snb-csv.util';

const CSV =
  '\uFEFF"CubeId";"devkum"\n"PublishingDate";"2026-12-01 14:30"\n\n"Date";"D0";"D1";"Value"\n' +
  '"2024-01";"M1";"USD1";"0.86"\n"2026-11";"M0";"USD1";"0.83117"\n"2026-11";"M1";"USD1";"0.8397"\n' +
  '"2026-11";"M1";"JPY100";"0.52562"\n"2026-11";"M1";"USD3M";"0.8218"\n"2026-11";"M1";"DKK100";\n';

describe('parseSnbCsv', () => {
  it('reads month-end rates per single unit, franc as target', () => {
    expect(parseSnbCsv(CSV, '2026-01')).toEqual([
      { currency: 'USD', date: '20261130', rate: 0.8397 },
      { currency: 'JPY', date: '20261130', rate: expect.closeTo(0.0052562) },
    ]);
  });

  it('an HTML page gives no rates', () => expect(parseSnbCsv('<!doctype html>', '2026-01')).toEqual([]));

  it('does not care about CRLF line ends or the BOM', () => {
    expect(parseSnbCsv(CSV.replace(/\n/g, '\r\n'), '2026-01')).toEqual(parseSnbCsv(CSV, '2026-01'));
    expect(parseSnbCsv(CSV.replace('\uFEFF', ''), '2026-01')).toEqual(parseSnbCsv(CSV, '2026-01'));
  });

  it('keeps the month it starts from and drops the earlier ones', () => {
    expect(parseSnbCsv(CSV, '2024-01').map((r) => r.date)).toEqual(['20240131', '20261130', '20261130']);
    expect(parseSnbCsv(CSV, '2026-12')).toEqual([]);
  });

  it('uses the last day of a leap-year February', () => {
    const csv = '"Date";"D0";"D1";"Value"\n"2024-02";"M1";"EUR1";"0.95"\n"2026-02";"M1";"EUR1";"0.93"\n';
    expect(parseSnbCsv(csv, '2024-01').map((r) => r.date)).toEqual(['20240229', '20260228']);
  });

  it('skips a rate that is zero, negative or not a number', () => {
    const csv = '"Date";"D0";"D1";"Value"\n"2026-11";"M1";"USD1";"0"\n"2026-11";"M1";"EUR1";"-1"\n"2026-11";"M1";"GBP1";"abc"\n';
    expect(parseSnbCsv(csv, '2026-01')).toEqual([]);
  });
});

describe('snbFromMonth', () => {
  it('counts 24 months including the current one', () => {
    expect(snbFromMonth(Date.UTC(2026, 11, 17))).toBe('2025-01');
    expect(snbFromMonth(Date.UTC(2026, 0, 5))).toBe('2024-02');
  });
});
