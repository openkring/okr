// apps/functions/src/ledger/get-annual-accounts.ts
//
// The Jahresrechnungen (Bilanz and Erfolgsrechnung) of the closed years, for every registered member. The ledger and its
// balances stay closed to members (firestore.rules `isLedgerReader`): this answers account totals of locked, past fiscal
// years of the app's DEFAULT books only — no Kostenstelle, no project, no month, no booking, no running year.

import { CallableRequest, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

import { AccountingConfigCollection, AppConfigCollection, LedgerBalanceCollection, LedgerBalanceModel, PeriodCollection, UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';
import { checkAppCheckToken, checkAuthentication, tenantIdOfUserData } from '@okr/shared-util-functions';
import { AnnualAccounts, buildAnnualStatements, closedFiscalYears, fiscalYearOf } from '@okr/finance-reporting-util';

import { hasStaleLockedYear, isSingleTenantBooks, PeriodLike, storeDateTimeInZurich } from './ledger-balance.util';
import { booksOf } from './ledger-books';
import { refreshLedgerBalances, RefreshBooks } from './refresh-ledger-balances';

const CF_NAME = 'ledger';

type StoredBalance = Pick<LedgerBalanceModel, 'year' | 'cells' | 'locks' | 'version'>;

async function readBalances(db: Firestore, books: RefreshBooks): Promise<StoredBalance[]> {
  const snap = await db.collection(LedgerBalanceCollection)
    .where('tenants', 'array-contains-any', books.tenants).where('accountingTenantId', '==', books.accountingTenantId).get();
  return snap.docs.map(d => d.data() as StoredBalance);
}

export async function getAnnualAccounts(request: CallableRequest<{ accountingTenantId?: unknown }>): Promise<AnnualAccounts> {
  checkAppCheckToken(request as never, CF_NAME);
  checkAuthentication(request as never, CF_NAME);
  const db = getFirestore();
  const user = (await db.collection('users').doc(request.auth?.uid ?? '').get()).data();
  const tenantId = tenantIdOfUserData(user);
  if (!tenantId) throw new HttpsError('failed-precondition', 'User is not linked to a tenant.');
  if (!hasRole('registered', { roles: user?.['roles'] ?? {} } as UserModel)) throw new HttpsError('permission-denied', 'not a registered user');

  // The books are named by the caller, but only the app's default books are open to members: another set of books
  // of the same app tenant (scs also keeps gss) is refused.
  const accountingTenantId = typeof request.data?.accountingTenantId === 'string' ? request.data.accountingTenantId.trim() : '';
  if (!accountingTenantId) throw new HttpsError('invalid-argument', 'accountingTenantId is required');
  const defaultBooks = (await db.collection(AppConfigCollection).doc(tenantId).get()).data()?.['defaultAccountingTenantId'];
  if (accountingTenantId !== defaultBooks) throw new HttpsError('permission-denied', 'not the default books');
  const config = (await db.collection(AccountingConfigCollection).doc(accountingTenantId).get()).data();
  if (!config || !((config['tenants'] as unknown[] | undefined) ?? []).includes(tenantId)) throw new HttpsError('not-found', 'unknown books');

  const { books, alwaysFull } = booksOf(accountingTenantId, config);
  if (!isSingleTenantBooks(books.tenants)) throw new HttpsError('failed-precondition', 'books of exactly one tenant needed', { reason: 'shared-books' });
  const periods = (await db.collection(PeriodCollection)
    .where('tenants', 'array-contains-any', books.tenants).where('accountingTenantId', '==', accountingTenantId).get())
    .docs.map(d => ({ ...d.data(), okey: d.id }) as PeriodLike & { year?: number; isArchived?: boolean });
  const today = storeDateTimeInZurich(new Date()).slice(0, 8);
  const years = closedFiscalYears(periods, fiscalYearOf(today, books.fiscalYearStart));
  if (years.length === 0) return { accountingTenantId, statements: [] };

  // Figures computed before the year was locked may miss its last bookings: recompute once, then they are reused.
  let docs = await readBalances(db, books);
  if (docs.length === 0 || hasStaleLockedYear(docs, accountingTenantId, books.fiscalYearStart, new Map(periods.map(p => [p.okey, p])))) {
    await refreshLedgerBalances(db, books, { full: alwaysFull });
    docs = await readBalances(db, books);
  }
  return { accountingTenantId, statements: buildAnnualStatements(docs, years, books.fiscalYearStart) };
}
