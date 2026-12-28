import { describe, it, expect } from 'vitest';
import { toCents } from './ocr-extract.util';
import { qrToRawExtraction, skipMismatchCheck, WITHOUT_AI_BOOKING_NOTE, keepsPriorResult } from './qr-fallback.util';

const QR = ['SPC', '0200', '1', 'CH4431999123000889012', 'S', 'iWay AG', '', '', '', '', 'CH',
  '', '', '', '', '', '', '', '39.00', 'CHF', '', '', '', '', '', '', '',
  'QRR', '210000000003139471430009017', 'DSL 09', 'EPD'].join('\r\n');

describe('qrToRawExtraction', () => {
  it('fills the fields Gemini would have filled from a QR-bill', () => {
    expect(qrToRawExtraction(QR)).toMatchObject({
      vendor: 'iWay AG', creditorName: 'iWay AG', grossAmount: 39, currency: 'CHF',
      creditorIban: 'CH4431999123000889012', reference: '210000000003139471430009017', invoiceDate: '',
    });
  });
  it('survives the francs-to-cents conversion of the extraction', () => {
    expect(toCents(qrToRawExtraction(QR).grossAmount)).toBe(3900);
    expect(toCents(qrToRawExtraction(QR.replace('39.00', '0.10')).grossAmount)).toBe(10);
  });
  it('gives amount 0 for a QR-bill without an amount', () => {
    expect(qrToRawExtraction(QR.replace('39.00', '')).grossAmount).toBe(0);
  });
  it('gives amount 0 and no exception for no QR-bill', () => {
    const raw = qrToRawExtraction('');
    expect(raw.grossAmount).toBe(0);
    expect(raw.vendor).toBe('');
    expect(raw.invoiceDate).toBe('');
  });
});

describe('skipMismatchCheck', () => {
  it('skips when any receipt was read without AI', () => {
    expect(skipMismatchCheck([{}, { withoutAi: true }])).toBe(true);
  });
  it('does not skip otherwise', () => {
    expect(skipMismatchCheck([{}])).toBe(false);
  });
});

describe('WITHOUT_AI_BOOKING_NOTE', () => {
  it('is the agreed text', () => {
    expect(WITHOUT_AI_BOOKING_NOTE).toBe('Beleg nicht automatisch gelesen, bitte Konto, Datum und Betrag prüfen');
  });
});

describe('keepsPriorResult', () => {
  const read = { documentKey: 'd1', withoutAi: false };
  it('keeps what Gemini read when the uploader does not agree', () => {
    expect(keepsPriorResult(read, false)).toBe(true);
    expect(keepsPriorResult({ documentKey: 'd1' }, false)).toBe(true);   // from before the flag existed
  });
  it('reads again with consent, after a failed extraction and when Gemini was not used', () => {
    expect(keepsPriorResult(read, true)).toBe(false);
    expect(keepsPriorResult({ documentKey: '' }, false)).toBe(false);
    expect(keepsPriorResult({ documentKey: 'd1', withoutAi: true }, false)).toBe(false);
    expect(keepsPriorResult(undefined, false)).toBe(false);
  });
});
