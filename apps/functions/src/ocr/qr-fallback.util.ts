import { qrFieldsOf } from './bill-scan.util';
import type { OcrRawExtraction } from './ocr-schema';

/** Note on a booking whose receipt Gemini did not read (spec 2026-12-16 §6.1). */
export const WITHOUT_AI_BOOKING_NOTE = 'Beleg nicht automatisch gelesen, bitte Konto, Datum und Betrag prüfen';

/** What the Swiss QR-bill alone says, in the shape Gemini would have returned. No QR or no amount: amount 0. */
export function qrToRawExtraction(qrBill: string): OcrRawExtraction {
  const qr = qrFieldsOf(qrBill);
  return {
    vendor: qr.qrCreditorName,
    creditorName: qr.qrCreditorName,
    invoiceDate: '',
    grossAmount: qr.qrAmount > 0 ? qr.qrAmount / 100 : 0,
    currency: qr.qrCurrency,
    creditorIban: qr.qrIban,
    reference: qr.qrReference,
  };
}

/** There is no read total to compare with the entered amount when any receipt was not read by Gemini. */
export function skipMismatchCheck(results: { withoutAi?: boolean }[]): boolean {
  return results.some((r) => r.withoutAi === true);
}

/**
 * «Read again» without the uploader's consent: a result Gemini once read stays, because reading it again without
 * Gemini would only replace it with less. `documentKey` is empty when the extraction itself failed.
 */
export function keepsPriorResult(prior: { documentKey?: string; withoutAi?: boolean } | undefined, hasConsent: boolean): boolean {
  return !hasConsent && !!prior?.documentKey && prior.withoutAi !== true;
}
