// apps/functions/src/cost-center/migrate-cost-centers.ts
//
// One-off migrations of spec 1.65 §6.4, triggered from the Kostenstellen list (treasurer):
//   free-text — expenses.costCenterId, ocr-rules.costCenterId, assets.costCenter were free text
//               and become the okey of an active leaf cost centre (or '' when nothing matches);
//   backfill  — posted booking lines of ONE fiscal year (request.fiscalYear, default the current one)
//               without a cost centre get the default of their account (then the book default).
//               A future year is refused. Locked periods are filled too (D19, amended 2026-10-10): the
//               Kostenstelle is an analytic dimension — no amount, account or balance changes. The response
//               names the year and how many of the filled lines lie in a locked period.
// Idempotent: a second run finds nothing to change. `dryRun` counts and lists without writing.

import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { logger } from 'firebase-functions/v2';
import { getFirestore, type Firestore, type WriteBatch } from 'firebase-admin/firestore';

import { checkAppCheckToken, checkAuthentication, checkRoles, getCallerTenantId } from '@okr/shared-util-functions';
import { getTodayStr } from '@okr/shared-util-core';

import { fiscalYear } from '../bank-import/bank-import.util';
import { loadFiscalYearStart, touchedPeriodKeys } from '../booking/period-lock';
import { costCenterKeyForLine, loadCostCenterContext } from './cost-center-context';
import { backfillYear, bookOfDoc, decideFreeText, freeTextBlocker, lockedBookingKeys } from './cost-center-migration.util';
import { booksOf } from '../ledger/ledger-books';
import { refreshLedgerBalances } from '../ledger/refresh-ledger-balances';

import { onSecureCall } from '../_shared/secure-call';
const REGION = 'europe-west6';
const CF_NAME = 'migrateCostCenters';
const BATCH = 400;
const IN_CHUNK = 30;

interface MigrateRequest { accountingTenantId?: string; step?: 'free-text' | 'backfill'; dryRun?: boolean; fiscalYear?: number }
interface Unmatched { collection: string; okey: string; value: string }
/**
 * `lockedSkipped`: always 0 since D19 was amended (kept for clients that still read it).
 * `inLockedPeriods`: backfill lines that get (dry run: would get) a Kostenstelle and lie in a locked period.
 * `fiscalYear`: the year a backfill processed (0 for free-text) — a client checks it against the year it asked for.
 */
interface MigrateResponse { scanned: number; updated: number; unmatched: Unmatched[]; unattributed: Unmatched[]; lockedSkipped: number; inLockedPeriods: number; fiscalYear: number }

/** [collection, field] of the free-text sources. */
const FREE_TEXT_SOURCES: [string, string][] = [['expenses', 'costCenterId'], ['ocr-rules', 'costCenterId'], ['assets', 'costCenter']];

/** Commits in chunks of BATCH writes. */
class BatchWriter {
  private batch: WriteBatch;
  private pending = 0;
  constructor(private readonly db: Firestore) { this.batch = db.batch(); }
  public async update(ref: FirebaseFirestore.DocumentReference, patch: Record<string, unknown>): Promise<void> {
    this.batch.update(ref, patch);
    if (++this.pending >= BATCH) await this.flush();
  }
  public async flush(): Promise<void> {
    if (this.pending === 0) return;
    await this.batch.commit();
    this.batch = this.db.batch();
    this.pending = 0;
  }
}

export const migrateCostCenters = onSecureCall('migrateCostCenters',
  { region: REGION, enforceAppCheck: true, cors: true, timeoutSeconds: 540, memory: '512MiB' },
  async (request: CallableRequest<MigrateRequest>): Promise<MigrateResponse> => {
    checkAppCheckToken(request as never, CF_NAME);
    checkAuthentication(request as never, CF_NAME);
    await checkRoles(request as never, CF_NAME, ['treasurer']);
    const tenantId = await getCallerTenantId(request as never, CF_NAME);

    const accountingTenantId = (request.data?.accountingTenantId ?? '').trim();
    const step = request.data?.step;
    const dryRun = request.data?.dryRun === true;
    if (!accountingTenantId) throw new HttpsError('invalid-argument', 'accountingTenantId is required');
    if (step !== 'free-text' && step !== 'backfill') throw new HttpsError('invalid-argument', 'step must be free-text or backfill');

    const db = getFirestore();
    const config = await db.collection('accounting-configs').doc(accountingTenantId).get();
    if (((config.data()?.['accountingBackend'] as string | undefined) ?? 'native') !== 'native') {
      throw new HttpsError('failed-precondition', 'accounting-backend-not-native');
    }

    const result = step === 'free-text'
      ? await migrateFreeText(db, tenantId, accountingTenantId, dryRun)
      : await backfillFiscalYear(db, tenantId, accountingTenantId, request.data?.fiscalYear, dryRun);
    logger.info(`${CF_NAME}: ${step} ${dryRun ? 'dry run' : 'applied'} year=${result.fiscalYear} scanned=${result.scanned} updated=${result.updated} unmatched=${result.unmatched.length} inLockedPeriods=${result.inLockedPeriods}`);
    // the migration fills locked years on purpose (D19), which the reuse of locked balances cannot see (spec 1.177 §6.2)
    if (!dryRun && result.updated > 0) {
      try {
        await refreshLedgerBalances(db, booksOf(accountingTenantId, config.data() ?? {}).books, { full: true });
      } catch (err) {
        logger.error(`${CF_NAME}: ledger balance refresh failed`, err);
      }
    }
    return result;
  },
);

async function migrateFreeText(db: Firestore, tenantId: string, accountingTenantId: string, dryRun: boolean): Promise<MigrateResponse> {
  const ctx = await loadCostCenterContext(db, tenantId, accountingTenantId);
  // no active leaf in this book: nothing could match, so the step would clear every legacy value
  const blocker = freeTextBlocker(ctx.costCenters, accountingTenantId);
  if (blocker) throw new HttpsError('failed-precondition', blocker, { reason: blocker });
  // every centre of the tenant, whatever its book or archive state: such an okey is never cleared
  const allCenters = await db.collection('cost-centers').where('tenants', 'array-contains', tenantId).get();
  const allKeys = new Set(allCenters.docs.map(d => d.id));
  // account okey → its book, over ALL books of the tenant: a doc whose account sits in another book is skipped, not unattributed
  const accountSnap = await db.collection('accounts').where('tenants', 'array-contains', tenantId).get();
  const accountBook = new Map<string, string>();
  for (const a of accountSnap.docs) {
    const book = a.data()['accountingTenantId'];
    if (typeof book === 'string' && book !== '') accountBook.set(a.id, book);
  }
  const writer = new BatchWriter(db);
  const unmatched: Unmatched[] = [];
  const unattributed: Unmatched[] = [];
  let scanned = 0;
  let updated = 0;
  for (const [collection, field] of FREE_TEXT_SOURCES) {
    const snap = await db.collection(collection).where('tenants', 'array-contains', tenantId).get();
    for (const doc of snap.docs) {
      const data = doc.data();
      const value = typeof data[field] === 'string' ? (data[field] as string) : '';
      if (value.trim() === '') continue;
      scanned++;
      // the document's book: its own field, else the book of its account (ocr-rules have no field)
      const docBook = bookOfDoc(data['accountingTenantId'] as string | undefined, data['accountKey'] as string | undefined, accountBook);
      const decision = decideFreeText(value, docBook, accountingTenantId, ctx.costCenters, allKeys);
      if (decision.action === 'unattributed') { unattributed.push({ collection, okey: doc.id, value }); continue; }
      if (decision.action !== 'rewrite' && decision.action !== 'clear') continue;
      if (decision.action === 'clear') unmatched.push({ collection, okey: doc.id, value });
      updated++;
      if (!dryRun) await writer.update(doc.ref, { [field]: decision.action === 'rewrite' ? decision.newValue : '' });
    }
  }
  await writer.flush();
  return { scanned, updated, unmatched, unattributed, lockedSkipped: 0, inLockedPeriods: 0, fiscalYear: 0 };
}

async function backfillFiscalYear(db: Firestore, tenantId: string, accountingTenantId: string, requestedYear: unknown, dryRun: boolean): Promise<MigrateResponse> {
  const fiscalYearStart = await loadFiscalYearStart(db, accountingTenantId);
  const year = backfillYear(requestedYear, fiscalYear(getTodayStr(), fiscalYearStart));
  if (year === undefined) throw new HttpsError('invalid-argument', 'fiscalYear must be the current or a past fiscal year (2000 or later)');

  const bookings = await db.collection('bookings')
    .where('accountingTenantId', '==', accountingTenantId)
    .where('tenants', 'array-contains', tenantId)
    .get();
  const current = bookings.docs
    .filter(b => b.data()['status'] === 'posted')
    .map(b => ({ okey: b.id, date: b.data()['date'] as string | undefined }))
    .filter(b => typeof b.date === 'string' && /^\d{8}$/.test(b.date) && fiscalYear(b.date, fiscalYearStart) === year);
  const bookingKeys = current.map(b => b.okey);
  // locked periods are filled too (only an analytic dimension changes); they are counted for the report
  const periodKeys = touchedPeriodKeys(accountingTenantId, current.map(b => b.date), fiscalYearStart);
  const periodSnaps = periodKeys.length ? await db.getAll(...periodKeys.map(k => db.collection('periods').doc(k))) : [];
  const lockedPeriods = new Set(periodSnaps.filter(p => p.exists && p.data()?.['isLocked'] === true).map(p => p.id));
  const locked = lockedBookingKeys(current, accountingTenantId, fiscalYearStart, lockedPeriods);

  const ctx = await loadCostCenterContext(db, tenantId, accountingTenantId);
  const writer = new BatchWriter(db);
  let scanned = 0;
  let updated = 0;
  let inLockedPeriods = 0;
  for (let i = 0; i < bookingKeys.length; i += IN_CHUNK) {
    const lines = await db.collection('booking-lines').where('bookingKey', 'in', bookingKeys.slice(i, i + IN_CHUNK)).get();
    for (const line of lines.docs) {
      const data = line.data();
      if (!((data['tenants'] as string[] | undefined) ?? []).includes(tenantId) || data['accountingTenantId'] !== accountingTenantId) continue;
      scanned++;
      if (typeof data['costCenterKey'] === 'string' && data['costCenterKey'].trim() !== '') continue;
      const key = costCenterKeyForLine(ctx, String(data['accountKey'] ?? ''));
      if (!key) continue;
      if (locked.has(String(data['bookingKey'] ?? ''))) inLockedPeriods++;
      updated++;
      if (!dryRun) await writer.update(line.ref, { costCenterKey: key });
    }
  }
  await writer.flush();
  return { scanned, updated, unmatched: [], unattributed: [], lockedSkipped: 0, inLockedPeriods, fiscalYear: year };
}
