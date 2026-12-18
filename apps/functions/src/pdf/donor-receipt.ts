// apps/functions/src/pdf/donor-receipt.ts
//
// A donor downloads their own Gönnerbestätigung (spec 1.210). The books are read server-side: a
// member never reads bookings, and the amounts on the receipt cannot be forged by the client.
// The caller's person comes from users/{uid}.personKey only, never from the request.
import { HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import type { Firestore } from 'firebase-admin/firestore';

import {
  AccountCollection,
  AccountingConfigCollection,
  AddressCollection,
  AddressModel,
  AVATAR_INFO_SHAPE,
  AvatarInfo,
  BookingCollection,
  BookingLineCollection,
  BookingLineModel,
  BookingModel,
  PersonCollection,
  PersonModel,
  UserCollection,
} from '@okr/shared-models';
import { pickCurrentFavoritePostal, SYSTEM_TENANT } from '@okr/shared-util-core';
import { getCallerTenantId } from '@okr/shared-util-functions';
import {
  buildReceiptPayload,
  collectAllReceiptPayments,
  currentYearZurich,
  DonorReceiptRendered,
  DonorReceiptRequest,
  DonorReceiptSummary,
  provisionalNote,
  ReceiptPayment,
  summarizeDonorYears,
} from '@okr/finance-booking-util';

import { assertBooksShared, isBooksShared, personKeyOf, resolveReceiptAction } from './donor-receipt-auth';
import { checkRateLimit } from './rate-limiter';
import { renderDocument } from './render-document';
import { resolveIsAdmin } from './resolve-admin';
import { impersonatorOf, originOf, recordServerExport } from '../security/server-export';

import { onSecureCall } from '../_shared/secure-call';
/** `bookingKey in [...]`: Firestore allows 30 values. */
const IN_CHUNK = 30;

/** Summary rate limit: one call per 2 s per user (separate bucket from the render limit). */
const SUMMARY_MIN_INTERVAL_MS = 2_000;

/** The donor's posted bookings in the books, their lines, and the account number per account okey. */
async function readDonorBooks(
  db: Firestore,
  books: string,
  personKey: string,
): Promise<{ bookings: BookingModel[]; linesByBooking: Map<string, BookingLineModel[]>; accountIdByKey: Map<string, string> }> {
  // Two equality filters only (merged single-field indexes); a booking without counterparty never matches.
  const bookingSnap = await db.collection(BookingCollection)
    .where('accountingTenantId', '==', books)
    .where('counterparty.key', '==', personKey)
    .get();
  const bookings = bookingSnap.docs
    .map((d) => ({ ...(d.data() as BookingModel), okey: d.id }))
    .filter((b) => b.counterparty?.modelType === 'person' && b.isArchived !== true && b.accountingTenantId === books);

  const linesByBooking = new Map<string, BookingLineModel[]>();
  const keys = bookings.map((b) => b.okey);
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += IN_CHUNK) chunks.push(keys.slice(i, i + IN_CHUNK));
  const lineSnaps = await Promise.all(
    chunks.map((chunk) => db.collection(BookingLineCollection).where('bookingKey', 'in', chunk).get()),
  );
  for (const snap of lineSnaps) {
    for (const d of snap.docs) {
      const line = { ...(d.data() as BookingLineModel), okey: d.id };
      if (line.isArchived === true) continue;
      linesByBooking.set(line.bookingKey, [...(linesByBooking.get(line.bookingKey) ?? []), line]);
    }
  }

  const accountIdByKey = new Map<string, string>();
  if (bookings.length > 0) {
    const accountSnap = await db.collection(AccountCollection).where('accountingTenantId', '==', books).get();
    for (const d of accountSnap.docs) {
      const id = d.data()['id'];
      if (typeof id === 'string' && id) accountIdByKey.set(d.id, id);
    }
  }
  return { bookings, linesByBooking, accountIdByKey };
}

/** Every posted payment of the person onto the action's trigger accounts, all years. */
async function readDonorPayments(db: Firestore, books: string, personKey: string, accountIds: string[]): Promise<ReceiptPayment[]> {
  const { bookings, linesByBooking, accountIdByKey } = await readDonorBooks(db, books, personKey);
  const donor: AvatarInfo = { ...AVATAR_INFO_SHAPE, key: personKey, modelType: 'person' };
  return collectAllReceiptPayments(donor, accountIds, bookings, linesByBooking, accountIdByKey);
}

/** Account name per account number, for rows without a configured label. */
async function readAccountNames(db: Firestore, books: string): Promise<Map<string, string>> {
  const snap = await db.collection(AccountCollection).where('accountingTenantId', '==', books).get();
  const names = new Map<string, string>();
  for (const d of snap.docs) {
    const id = d.data()['id'];
    const name = d.data()['name'];
    if (typeof id === 'string' && typeof name === 'string') names.set(id, name);
  }
  return names;
}

/** The current favourite postal address of the person (same selection as AddressService.getFavoritePostalAddress). */
async function readFavoritePostalAddress(db: Firestore, personKey: string, tenantId: string): Promise<AddressModel | undefined> {
  const snap = await db.collection(AddressCollection)
    .where('parentKey', '==', `person.${personKey}`)
    .where('addressChannel', '==', 'postal')
    .get();
  const rows = snap.docs
    .map((d) => ({ ...(d.data() as AddressModel), okey: d.id }))
    .filter((a) => (a.tenants ?? []).some((t) => t === tenantId || t === SYSTEM_TENANT));
  return pickCurrentFavoritePostal(rows);
}

function validYear(year: unknown): number {
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 1900) {
    throw new HttpsError('invalid-argument', 'year must be an integer');
  }
  return year;
}

export const getDonorReceipt = onSecureCall<DonorReceiptRequest, Promise<DonorReceiptSummary | DonorReceiptRendered>>('getDonorReceipt',
  {
    region: 'europe-west6',
    enforceAppCheck: true,
    // renders in Chromium, like generateDocument
    memory: '2GiB',
    timeoutSeconds: 120,
    minInstances: 0,
    maxInstances: 10,
    concurrency: 1,
  },
  async (request) => {
    if (!request.auth) {
      throw new HttpsError('unauthenticated', 'Authentication required');
    }
    const uid = request.auth.uid;
    const tenantId = await getCallerTenantId(request as never, 'getDonorReceipt');
    const data = (request.data ?? {}) as Partial<DonorReceiptRequest>;
    if (data.mode !== 'summary' && data.mode !== 'render') {
      throw new HttpsError('invalid-argument', 'mode must be summary or render');
    }

    // The books come from the action, never from the tenant; they must be shared with the caller's tenant.
    const action = resolveReceiptAction(data.actionId as string);
    const books = action.trigger.accountingTenantId;
    const db = getFirestore();
    const configSnap = await db.collection(AccountingConfigCollection).doc(books).get();
    const configTenants = configSnap.data()?.['tenants'] as string[] | undefined;
    // Summary runs on every profile view in every app: books not shared with this tenant just mean
    // "no receipts here", not an error. Render keeps permission-denied.
    if (data.mode === 'summary' && !isBooksShared(configTenants, tenantId)) return { years: [] };
    assertBooksShared(configTenants, tenantId);

    const userSnap = await db.collection(UserCollection).doc(uid).get();
    const personKey = personKeyOf(userSnap.data()) ?? '';
    const now = new Date();
    const currentYear = currentYearZurich(now);

    if (data.mode === 'summary') {
      if (!personKey) return { years: [] };
      // own bucket and a short interval: the summary must not use up the render allowance
      await checkRateLimit(uid, false, { scope: 'donorReceiptSummary', minIntervalMs: SUMMARY_MIN_INTERVAL_MS });
      const payments = await readDonorPayments(db, books, personKey, action.trigger.accountIds);
      return { years: summarizeDonorYears(payments, currentYear) };
    }

    // — render —
    const year = validYear((data as { year?: unknown }).year);
    if (!personKey) {
      throw new HttpsError('failed-precondition', 'No person linked to this user', { reason: 'no-person' });
    }
    if (year > currentYear) {
      throw new HttpsError('invalid-argument', 'year lies in the future');
    }
    const payments = (await readDonorPayments(db, books, personKey, action.trigger.accountIds)).filter((p) => p.date.startsWith(String(year)));
    if (payments.length === 0) {
      throw new HttpsError('not-found', `No payments in ${year}`);
    }

    const isAdmin = await resolveIsAdmin(uid, request.auth.token as unknown as Record<string, unknown>);
    await checkRateLimit(uid, isAdmin);

    const address = await readFavoritePostalAddress(db, personKey, tenantId);
    if (!address) {
      throw new HttpsError('failed-precondition', 'No postal address', { reason: 'no-address' });
    }
    const personSnap = await db.collection(PersonCollection).doc(personKey).get();
    if (!personSnap.exists) {
      throw new HttpsError('failed-precondition', 'Person not found', { reason: 'no-person' });
    }
    const person = { ...(personSnap.data() as PersonModel), okey: personSnap.id };

    // Row label: the action's configured label, else the account name (read only when needed).
    const needsNames = payments.some((p) => !action.accountLabels?.[p.accountId]);
    const names = needsNames ? await readAccountNames(db, books) : new Map<string, string>();
    const label = (accountId: string): string =>
      action.accountLabels?.[accountId] ?? names.get(accountId) ?? accountId;

    const payload = {
      ...(action.staticPayload ?? {}),
      ...buildReceiptPayload({ kind: 'person', person }, address, payments, year, label),
      provisionalNote: provisionalNote(year, now),
    };

    const res = await renderDocument(
      {
        templateId: action.templateId,
        payload,
        options: {
          outputFormat: 'pdf',
          storageMode: 'persist',
          margin: { top: '0', right: '0', bottom: '0', left: '0' },
          metadata: { entityType: 'donorReceipt', entityId: `${books}.${personKey}.${year}` },
        },
      },
      uid,
      tenantId,
    );
    // pii when the receipt is about another person than the caller's (today it is always the caller's own)
    await recordServerExport({
      uid, tenantId, kind: 'pdf', feature: 'donorReceipt', pii: person.okey !== personKey, rows: 1,
      ...originOf(request.rawRequest), impersonatedBy: impersonatorOf(request.auth.token), functionName: 'getDonorReceipt',
    });
    return { url: res.url };
  },
);
