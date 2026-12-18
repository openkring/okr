// Payment fraud (spec 1.228 §8a, rules F1–F2; F3 lives in audit-triggers.ts).
//
// `recordPaymentRelease`: a payment order approved (approvePaymentOrder) or its pain.001 file generated
// (generatePain001) is recorded as a `paymentRelease` activity of the releasing user, with the books
// (`details.books`, the accountingTenantId of the order, never the app tenant) and the order key. It raises
// `paymentFraud` only when a rule fires:
// - F1 ibanThenPayment: a recipient IBAN of the order was changed (a `bankDetailChange` activity, recorded by
//   the address and bill triggers) within IBAN_PAYMENT_WINDOW_MS (7 days); a change already reported at an earlier release of the order
//   (it carried that hash, and the change came before it) is not counted again;
// - F2 paymentNewHolder: the first release of these books by this user within 90 days, while another user
//   released for them.
// Both read by hash / books (index: type, details.ibanHash | details.books, at), so unrelated activities cannot
// push a match past the limit. A failed or capped read raises with `details.checkIncomplete`.
//
// An IBAN never enters an activity, event, log line or error: only `ibanHashOf` (uppercase, no whitespace,
// hash16). Awaited by the callable after its success; resolves within ACTIVITY_CHECK_BUDGET_MS and never
// throws, so it never changes the callable's answer.
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { evaluatePaymentRules, IBAN_PAYMENT_WINDOW_MS } from '@okr/security-event-util';
import { SecurityActivityCollection } from '@okr/shared-models';
import type { SecurityActivityModel } from '@okr/shared-models';
import { safeErrorCode } from '../_shared/error-code';
import { checkActivity } from './activity-check';
import type { CheckedActivity, Decide } from './activity-check';
import { hash16 } from './counters';
import { MAX_ID } from './limits';

/** F2 looks back on the releases of this window */
const RELEASE_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;
/** activities of one type a rule reads */
const TYPE_LIMIT = 500;
/** Firestore's cap on the values of one `in` filter */
const IN_LIMIT = 30;

export const BANK_DETAIL_CHANGE = 'bankDetailChange';
export const PAYMENT_RELEASE = 'paymentRelease';

/** The hash of an IBAN (uppercase, whitespace and dashes removed, hash16); '' for an empty IBAN. Pure. */
export const ibanHashOf = (iban: string): string => {
  const normalized = (iban ?? '').replace(/[\s-]+/g, '').toUpperCase();
  return normalized ? hash16(normalized) : '';
};

export interface PaymentReleaseInput {
  /** the releasing user */
  uid: string;
  /** the caller's app tenant */
  tenantId: string;
  /** the books (accountingTenantId of the order) */
  books: string;
  orderKey: string;
  /** the recipient IBANs of the order's payments (only their hashes are used) */
  ibans: string[];
  ip: string;
  userAgent: string;
  impersonatedBy?: string;
  functionName: string;
}

/** Activities read by a rule; `complete` is false when the read failed or hit TYPE_LIMIT. */
interface ActivityRead { acts: SecurityActivityModel[]; complete: boolean }

type Where = [field: string, op: '==' | 'in', value: unknown];

/** Activities of `type` (with `extra`) since `sinceIso`, newest first, at most TYPE_LIMIT. Never throws. */
async function readActivities(type: string, extra: Where, sinceIso: string): Promise<ActivityRead> {
  try {
    const snap = await getFirestore().collection(SecurityActivityCollection)
      .where('type', '==', type).where(...extra).where('at', '>=', sinceIso)
      .orderBy('at', 'desc').limit(TYPE_LIMIT).get();
    return { acts: snap.docs.map((d) => ({ ...(d.data() as SecurityActivityModel), okey: d.id })), complete: snap.docs.length < TYPE_LIMIT };
  } catch (error) {
    logger.warn(`recordPaymentRelease: reading ${type} failed (${safeErrorCode(error)})`);
    return { acts: [], complete: false };
  }
}

/** F1: the IBAN changes of `hashes` since `sinceIso`, in chunks of IN_LIMIT hashes. Never throws. */
async function readIbanChanges(hashes: readonly string[], sinceIso: string): Promise<ActivityRead> {
  const chunks: string[][] = [];
  for (let k = 0; k < hashes.length; k += IN_LIMIT) chunks.push(hashes.slice(k, k + IN_LIMIT));
  const reads = await Promise.all(chunks.map((c) => readActivities(BANK_DETAIL_CHANGE, ['details.ibanHash', 'in', c], sinceIso)));
  return { acts: reads.flatMap((r) => r.acts), complete: reads.every((r) => r.complete) };
}

/**
 * The F1/F2 signals of a release, from the activities read (the current release excluded by its key). F1 is
 * counted once per IBAN change and order: a change of a hash that the latest earlier release of this order
 * (`prior`, e.g. the approval before the pain.001 file) carried already, made before that release, was
 * reported then. A change after it, or of a hash it did not carry, fires again. Pure.
 */
export function paymentSignalsOf(
  i: { uid: string; books: string; orderKey: string; ibanHashes: readonly string[] },
  ibanChanges: readonly SecurityActivityModel[],
  releases: readonly SecurityActivityModel[],
  currentKey: string,
): { changedIbanHash: string; firstReleaseByHolder: boolean; booksHaveOtherHolder: boolean } {
  const ofBooks = releases.filter((a) => a.okey !== currentKey && a.details?.['books'] === i.books);
  const prior = ofBooks
    .filter((a) => a.details?.['orderKey'] === i.orderKey)
    .reduce<SecurityActivityModel | undefined>((latest, a) => (!latest || a.at > latest.at ? a : latest), undefined);
  const priorHashes = (prior?.details?.['ibanHashes'] ?? '').split(',').filter((h) => !!h);
  const reportedBefore = (a: SecurityActivityModel): boolean =>
    !!prior && priorHashes.includes(a.details['ibanHash']) && a.at <= prior.at;
  const changed = ibanChanges.find((a) =>
    !!a.details?.['ibanHash'] && i.ibanHashes.includes(a.details['ibanHash']) && !reportedBefore(a));
  return {
    changedIbanHash: changed?.details['ibanHash'] ?? '',
    firstReleaseByHolder: !ofBooks.some((a) => a.uid === i.uid),
    booksHaveOtherHolder: ofBooks.some((a) => !!a.uid && a.uid !== i.uid),
  };
}

/**
 * Records a payment release by `i.uid` for the books `i.books` and raises `paymentFraud` when F1 or F2 fires
 * (see the file header). Without a uid or books nothing is recorded. Never throws.
 */
export async function recordPaymentRelease(i: PaymentReleaseInput): Promise<void> {
  try {
    if (!i.uid || !i.books) return;
    const ibanHashes = [...new Set(i.ibans.map(ibanHashOf).filter((h) => !!h))].sort();
    const now = new Date();
    // our own id, so the rules can leave the release being recorded out of the releases they read
    const id = getFirestore().collection(SecurityActivityCollection).doc().id;
    const activity: CheckedActivity = {
      type: PAYMENT_RELEASE,
      tenants: i.tenantId ? [i.tenantId] : [],
      uid: i.uid.slice(0, MAX_ID),
      at: now.toISOString(),
      ip: i.ip,
      userAgent: i.userAgent.slice(0, 512),
      functionName: i.functionName,
      target: i.orderKey.slice(0, MAX_ID),
      ...(i.impersonatedBy ? { impersonatedBy: i.impersonatedBy.slice(0, MAX_ID) } : {}),
      // ibanHashes: the sorted hashes the release paid (never an IBAN), so a later release of the order knows them
      details: {
        books: i.books.slice(0, MAX_ID), orderKey: i.orderKey.slice(0, MAX_ID), count: String(i.ibans.length),
        ibanHashes: ibanHashes.join(','),
      },
    };
    const decide: Decide = async () => {
      const [ibanChanges, releases] = await Promise.all([
        ibanHashes.length
          ? readIbanChanges(ibanHashes, new Date(now.getTime() - IBAN_PAYMENT_WINDOW_MS).toISOString())
          : Promise.resolve({ acts: [], complete: true }),
        readActivities(PAYMENT_RELEASE, ['details.books', '==', i.books], new Date(now.getTime() - RELEASE_WINDOW_MS).toISOString()),
      ]);
      const s = paymentSignalsOf({ uid: i.uid, books: i.books, orderKey: i.orderKey, ibanHashes }, ibanChanges.acts, releases.acts, id);
      const r = evaluatePaymentRules({
        changedIbanPaid: !!s.changedIbanHash,
        firstReleaseByHolder: s.firstReleaseByHolder,
        booksHaveOtherHolder: s.booksHaveOtherHolder,
      });
      // a failed or capped read never passes as clean: raised with the rules fired so far (info at score 0)
      const incomplete = !ibanChanges.complete || !releases.complete;
      const details: Record<string, string> = {
        ...(s.changedIbanHash ? { ibanHash: s.changedIbanHash } : {}),
        ...(incomplete ? { checkIncomplete: 'true' } : {}),
      };
      return {
        type: 'paymentFraud', rules: r.rules, score: r.score, raise: r.rules.length > 0 || incomplete,
        ...(Object.keys(details).length ? { details } : {}),
      };
    };
    await checkActivity(activity, i.ip, decide, { id, onIdTaken: async () => undefined });
  } catch (error) {
    logger.warn(`recordPaymentRelease: ${i.functionName} failed (${safeErrorCode(error)})`);
  }
}
