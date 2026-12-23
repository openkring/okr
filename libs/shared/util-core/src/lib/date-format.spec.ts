import { format, parse } from 'date-fns';
import { describe, expect, it } from 'vitest';
import { DateFormat } from './date.util';
import { formatPattern, parsePattern } from './date-format';

const PATTERNS: string[] = [...Object.values(DateFormat), 'yyyyMM', 'dd.MM.yy HH:mm', 'dd.MM.yy HH:mm:ss'];
const REFERENCE = new Date(2026, 11, 23, 14, 35, 12, 345);

/** fixed edge cases plus a deterministic spread over 1850..2100, including DST change nights */
function sampleDates(): Date[] {
  const dates = [
    new Date(2024, 1, 29), new Date(2026, 1, 28, 23, 59, 59, 999), new Date(2026, 11, 31, 23, 59, 59),
    new Date(2026, 0, 1), new Date(1850, 0, 1), new Date(2100, 11, 31), new Date(9999, 11, 31),
    new Date(2026, 2, 29, 1, 59, 59), new Date(2026, 2, 29, 3, 0, 0), new Date(2026, 9, 25, 2, 30, 0),
  ];
  const early = new Date(2000, 0, 1);
  early.setFullYear(12, 4, 5);
  dates.push(early);
  const start = new Date(1850, 0, 1).getTime();
  const step = 17 * 86_400_000 + 3 * 3_600_000 + 7 * 60_000 + 11_000;
  for (let time = start; time < new Date(2100, 0, 1).getTime(); time += step) dates.push(new Date(time));
  return dates;
}

/** getTime() is NaN for both sides of two Invalid Dates, which toEqual treats as equal */
function expectParity(value: string, pattern: string): void {
  expect([value, pattern, parsePattern(value, pattern, REFERENCE).getTime()])
    .toEqual([value, pattern, parse(value, pattern, REFERENCE).getTime()]);
}

describe('date-format parity with date-fns', () => {
  const dates = sampleDates();

  it('formats every pattern identically', () => {
    for (const date of dates) {
      for (const pattern of PATTERNS) {
        expect(formatPattern(date, pattern)).toBe(format(date, pattern));
      }
    }
  });

  it('accepts a timestamp and throws on an invalid date', () => {
    expect(formatPattern(REFERENCE.getTime(), 'yyyyMMdd')).toBe('20261223');
    expect(() => formatPattern(new Date(NaN), 'yyyy')).toThrow(RangeError);
  });

  it('parses every formatted value identically', () => {
    for (const date of dates) {
      for (const pattern of PATTERNS) expectParity(format(date, pattern), pattern);
    }
  });

  it('parses damaged, nonexistent and loose input identically', () => {
    const inputs = [
      '', ' ', 'x', '0', '1', '12', '123', '1234', '12345', '20260229', '20240229', '19000229', '20261301',
      '20260001', '20260100', '20260132', '00000415', '19850000', '99991231', '2026115', '202611', '20260101 ',
      '20260101x', '29.02.2026', '31.4.1985', '1.1.2026', '01.01.26', '1.1.2026 9:5', '5.9.2026 24:00',
      '05.09.', '5.9', '31.2', '29.2', '1/2/3', '1/2/76', '31/12/99', '14:30', '1:2', '24:00', '12:60',
      '14:30:00', '2026-02-29', '2026-1-1', '2026-01-01T25:00:00', '2026-01-01T12:00:60', '2026-01-01 12:00:00',
      'Wed Dec 23 2026', 'wed dec 23 2026', 'Mon Dec 23 2026', 'We Dec 23 2026', 'W D 23 2026',
      'Xyz Dec 23 2026', 'Wed Xyz 23 2026', 'Wed Mar 1 2026 1:2:3', 'Wed M 23 2026', '20260329023000',
      '20261025023000', '20260101240000', '00010101',
    ];
    for (const input of inputs) {
      for (const pattern of PATTERNS) expectParity(input, pattern);
    }
  });

  it('parses single-character mutations identically', () => {
    for (const date of dates.slice(0, 40)) {
      for (const pattern of PATTERNS) {
        const value = format(date, pattern);
        for (let i = 0; i < value.length; i++) {
          expectParity(value.slice(0, i) + value.slice(i + 1), pattern);
          for (const char of ['0', '9', '.', 'a', ' ']) expectParity(value.slice(0, i) + char + value.slice(i + 1), pattern);
        }
      }
    }
  });

  it('throws on a token it does not support', () => {
    expect(() => formatPattern(REFERENCE, 'hh:mm')).toThrow(RangeError);
    expect(() => parsePattern('1', 'h', REFERENCE)).toThrow(RangeError);
  });
});
