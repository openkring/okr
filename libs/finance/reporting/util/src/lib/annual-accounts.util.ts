import { AccountModel, LedgerBalanceModel } from '@okr/shared-models';

import { sumCellsByAccount } from './ledger-balance.util';
import { buildReportRows, DebitCredit, fiscalYear, ReportRow, totalForClasses, yearResult } from './report.util';

export type ReportKind = 'balance' | 'income';

/** account okey → Σ debit − Σ credit, minor units; accounts without a saldo are left out. */
export type AccountNets = Record<string, number>;

/**
 * The Jahresrechnung of one closed fiscal year: account totals only. This is what every member may read, so it holds
 * no Kostenstelle, no project, no month and no booking.
 */
export interface AnnualStatement {
  year: number;
  label: string;          // '2025' or '2025/26'
  balance: AccountNets;   // cumulative up to the end of the year
  income: AccountNets;    // within the year
}

/** Answer of `ledger` › `getAnnualAccounts`: the closed years, newest first. */
export interface AnnualAccounts {
  accountingTenantId: string;
  statements: AnnualStatement[];
}

function toNets(amounts: Map<string, DebitCredit>): AccountNets {
  const nets: AccountNets = {};
  for (const [key, dc] of amounts) {
    const net = dc.debit - dc.credit;
    if (net !== 0) nets[key] = net;
  }
  return nets;
}

/** Account totals as the report builders take them. */
export function netsToAmounts(nets: AccountNets | undefined): Map<string, DebitCredit> {
  return new Map(Object.entries(nets ?? {}).map(([key, net]) => [key, { debit: net, credit: 0 }]));
}

/** The annual periods that are locked and lie before the running fiscal year, newest first. */
export function closedFiscalYears(periods: { year?: number; month?: number; isLocked?: boolean; isArchived?: boolean }[], currentFiscalYear: number): number[] {
  const years = periods
    .filter(p => p.isLocked === true && p.isArchived !== true && (p.month ?? 0) === 0)
    .map(p => p.year ?? 0)
    .filter(y => y > 0 && y < currentFiscalYear);
  return [...new Set(years)].sort((a, b) => b - a);
}

/** The statements of the given fiscal years, from the ledger balances of the books. */
export function buildAnnualStatements(docs: Pick<LedgerBalanceModel, 'year' | 'cells'>[], years: number[], fiscalYearStart: number): AnnualStatement[] {
  return years.map(year => {
    const fy = fiscalYear(year, fiscalYearStart);
    return {
      year, label: fy.label,
      balance: toNets(sumCellsByAccount(docs, '', fy.to)),
      income: toNets(sumCellsByAccount(docs, fy.from, fy.to)),
    };
  });
}

export interface StatementLabels {
  totalAssets: string; totalLiabilities: string; totalRevenue: string; totalExpense: string; profit: string; loss: string;
}

export interface StatementInput {
  accounts: AccountModel[];
  current: Map<string, DebitCredit>;
  previous: Map<string, DebitCredit>;
  /** the Jahresergebnis of both years */
  result: { current: number; previous: number };
  expandedKeys: string[];
  showZero: boolean;
  labels: StatementLabels;
  /** search filter of the account rows; totals and the result always stay */
  keep?: (row: ReportRow) => boolean;
}

/**
 * The rows of a Bilanz or Erfolgsrechnung with totals and the Jahresergebnis.
 *
 * The computed Jahresergebnis line is left out once the Abschlussbuchung has been posted: that entry books the result out
 * of the Erfolgskonten onto the Eigenkapital (9200 an 2979), and 9200 is in the `result` class `yearResult` sums — so for a
 * closed year the computed result is 0 while the real number stands on 2979 in the Bilanz and on 9200 in der
 * Erfolgsrechnung. Printing it again would be a second, empty Jahresgewinn line. While the year is still open the line is
 * the only place the result appears, and the Bilanz does not balance without it — hence "hide when zero", not "never show".
 * `showZero` brings it back with the other zero rows.
 */
export function buildStatementRows(kind: ReportKind, input: StatementInput): ReportRow[] {
  const { accounts, current, previous, result, expandedKeys, showZero, labels } = input;
  const synthetic = (okey: string, rowKind: 'total' | 'result', name: string, cur: number, prev: number): ReportRow =>
    ({ okey, id: '', name, depth: 0, kind: rowKind, hasChildren: false, isExpanded: false, current: cur, previous: prev });
  const section = (cls: 'assets' | 'liabilities' | 'revenue' | 'expense' | 'result'): ReportRow[] => {
    const rows = buildReportRows(accounts, [cls], current, previous, expandedKeys, showZero);
    return input.keep ? rows.filter(input.keep) : rows;
  };
  const total = (okey: string, cls: 'assets' | 'liabilities' | 'revenue' | 'expense', name: string, plus = { current: 0, previous: 0 }): ReportRow =>
    synthetic(okey, 'total', name, totalForClasses(accounts, [cls], current) + plus.current, totalForClasses(accounts, [cls], previous) + plus.previous);
  const resultRows = result.current === 0 && result.previous === 0 && !showZero
    ? []
    : [synthetic('year-result', 'result', result.current < 0 ? labels.loss : labels.profit, result.current, result.previous)];

  if (kind === 'balance') {
    return [
      ...section('assets'), total('total-assets', 'assets', labels.totalAssets),
      ...section('liabilities'), ...resultRows, total('total-liabilities', 'liabilities', labels.totalLiabilities, result),
    ];
  }
  return [
    ...section('revenue'), total('total-revenue', 'revenue', labels.totalRevenue),
    ...section('expense'), total('total-expense', 'expense', labels.totalExpense),
    ...section('result'), ...resultRows,
  ];
}

/** The rows of a closed year; `previous` is the closed year before it, when there is one. */
export function annualStatementRows(
  kind: ReportKind, accounts: AccountModel[], statement: AnnualStatement, previous: AnnualStatement | undefined, expandedKeys: string[], labels: StatementLabels,
): ReportRow[] {
  const result = {
    current: yearResult(accounts, netsToAmounts(statement.income)),
    previous: yearResult(accounts, netsToAmounts(previous?.income)),
  };
  return buildStatementRows(kind, {
    accounts, current: netsToAmounts(statement[kind]), previous: netsToAmounts(previous?.[kind]), result, expandedKeys, showZero: false, labels,
  });
}
