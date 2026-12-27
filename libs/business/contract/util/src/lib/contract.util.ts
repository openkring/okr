import { CONTRACT_STATES, ContractModel, ContractParty, ContractType, LoanTerms, MoneyModel, SubscriptionTerms } from '@okr/shared-models';
import { computeNextDeadline } from './contract-deadline.util';

export function newContractModel(tenantId: string): ContractModel {
  return new ContractModel(tenantId);
}

export function derivePartyPersonKeys(parties: ContractParty[]): string[] {
  return [...new Set((parties ?? [])
    .filter((p) => p.avatar?.modelType === 'person' && !!p.avatar.key)
    .map((p) => p.avatar.key))];
}

export function getContractIndex(c: ContractModel): string {
  const parties = (c.parties ?? []).map((p) => `${p?.avatar?.name1 ?? ''} ${p?.avatar?.name2 ?? ''}`.trim()).filter(Boolean).join(' ');
  return `n:${c.name} t:${c.contractType} nr:${c.contractNumber} p:${parties}`;
}

/** Everything the client computes on save and the scanner recomputes (spec §6.1). */
export function applyDerivedFields(c: ContractModel, today: string): ContractModel {
  const next = computeNextDeadline(c, today);
  return {
    ...c,
    partyPersonKeys: derivePartyPersonKeys(c.parties),
    isStrictlyConfidential: c.confidentiality === 'strictlyConfidential',
    nextDeadline: next.date,
    nextDeadlineKind: next.kind,
    index: getContractIndex(c),
  };
}

/** Fields only the Cloud Functions write (upload register, scanner): never part of a client update. */
export const SERVER_OWNED_CONTRACT_FIELDS = ['documents', 'remindersSent'] as const;

/** Optional top-level fields a user can clear; an undefined value must be deleted explicitly on update. */
export const CLEARABLE_CONTRACT_FIELDS = ['responsible', 'notice', 'value', 'loan', 'subscription'] as const;
export type ClearableContractField = typeof CLEARABLE_CONTRACT_FIELDS[number];

/** The client create payload: a fresh contract starts with no files and no reminders sent. */
export function toContractCreatePayload(c: ContractModel): ContractModel {
  return { ...c, documents: [], remindersSent: [] };
}

/** Clearable fields that are unset on the model and therefore must be deleted from the stored doc. */
export function clearedContractFields(c: ContractModel): ClearableContractField[] {
  return CLEARABLE_CONTRACT_FIELDS.filter((f) => c[f] === undefined || c[f] === null);
}

const DERIVED_CONTRACT_FIELDS = ['partyPersonKeys', 'isStrictlyConfidential', 'nextDeadline', 'nextDeadlineKind', 'index'] as const;

/**
 * What the user changed since the contract was opened, for a partial update: everything else stays as it is stored now, for
 * example an activation by a signature. The derived fields fit the contract as it is after the update.
 * `cleared` names the optional fields that the user emptied; they must be deleted explicitly.
 */
export function contractChanges(
  opened: ContractModel, edited: ContractModel, stored: ContractModel, today: string,
): { fields: Partial<ContractModel>; cleared: ClearableContractField[] } {
  const before = coalesceContract(opened) as unknown as Record<string, unknown>;
  const after = edited as unknown as Record<string, unknown>;
  const kept: readonly string[] = ['okey', ...SERVER_OWNED_CONTRACT_FIELDS, ...DERIVED_CONTRACT_FIELDS];
  const changed = Object.keys({ ...before, ...after }).filter((field) => !kept.includes(field) && !isSameValue(before[field], after[field]));
  const cleared = clearedContractFields(edited).filter((field) => changed.includes(field));
  const changes = Object.fromEntries(changed.map((field) => [field, after[field]]));
  const next = applyDerivedFields({ ...stored, ...changes }, today);
  const derived = Object.fromEntries(DERIVED_CONTRACT_FIELDS.map((field) => [field, next[field]]));
  const fields = Object.fromEntries(Object.entries(changes).filter(([, value]) => value !== undefined && value !== null));
  return { fields: { ...fields, ...derived }, cleared };
}

/** An empty entry and one that is missing are the same: old documents lack the newer fields. */
function isSameValue(a: unknown, b: unknown): boolean {
  if ((a ?? undefined) === (b ?? undefined)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a, b] as Record<string, unknown>[];
  return Object.keys({ ...left, ...right }).every((key) => isSameValue(left[key], right[key]));
}

/** Contract types that carry loan terms (the form's Darlehen section). */
export function isLoanType(type: ContractType | undefined): boolean {
  return type === 'loan' || type === 'mortgage';
}

/**
 * The model after the user picks another contract type:
 * - away from loan/mortgage: loan terms are dropped (undefined → deleted on update);
 * - to loan/mortgage: empty loan terms are seeded, and a NEW contract still on the default
 *   'internal' becomes 'confidential' (spec §5.2.3: member loan contracts default to confidential).
 *   An existing contract or a level the user picked deliberately is never touched.
 */
export function applyContractTypeChange(c: ContractModel, contractType: ContractType): ContractModel {
  // subscription terms follow the type: seeded on the way in, dropped (deleted on update) on the way out
  const changed = withoutForeignTerms({ ...c, contractType });
  if (contractType === 'subscription') return { ...changed, subscription: changed.subscription ?? newSubscriptionTerms() };
  if (!isLoanType(contractType)) return changed;
  const isNew = !c.okey;
  return {
    ...changed,
    loan: changed.loan ?? newLoanTerms(),
    confidentiality: isNew && (c.confidentiality ?? 'internal') === 'internal' ? 'confidential' : c.confidentiality,
  };
}

/** The model without the loan and subscription terms that its type does not have (undefined → to delete on update). */
export function withoutForeignTerms(c: ContractModel): ContractModel {
  return {
    ...c,
    loan: isLoanType(c.contractType) ? c.loan : undefined,
    subscription: c.contractType === 'subscription' ? c.subscription : undefined,
  };
}

/** Empty subscription terms (spec 1.198 §5.1): costs are entered by hand until a source is configured. */
export function newSubscriptionTerms(): SubscriptionTerms {
  return {
    vendor: undefined, plan: '', segment: 'operational', costSource: 'manual', sourceAccountId: '',
    billingUrl: '', processorKey: '', dpaUrl: '', paymentAccountKey: '',
  };
}

/**
 * Read-side normaliser for legacy docs (new model fields are undefined on old documents): `billKeys`
 * defaults to [], and a subscription gets its terms merged field by field over the defaults.
 */
export function coalesceContract(c: ContractModel): ContractModel {
  const billKeys = c.billKeys ?? [];
  if (c.contractType !== 'subscription') return { ...c, billKeys };
  const defined = Object.fromEntries(Object.entries(c.subscription ?? {}).filter(([, v]) => v !== undefined && v !== null));
  return { ...c, billKeys, subscription: { ...newSubscriptionTerms(), ...defined } };
}

/** A plain (prototype-free) MoneyModel in minor units, with the model's default currency/periodicity. */
export function newMoney(amount = 0): MoneyModel {
  return { ...new MoneyModel(amount) };
}

/** Empty loan terms, used when a contract is switched to loan/mortgage and has none yet. */
export function newLoanTerms(): LoanTerms {
  return {
    direction: 'borrowed', principal: newMoney(), interestRate: 0, rateFixedUntil: '',
    repayment: 'bullet', repaymentAmount: undefined, repaymentIntervalMonths: 0, maturityDate: '',
    accountNo: '', collateral: '', outstanding: undefined, outstandingAsOf: '',
  };
}

/** "90, 30, 7" → [90, 30, 7]: positive whole numbers only, unique, descending. */
export function parseLeadDays(text: string): number[] {
  const days = (text ?? '').split(/[,;\s]+/).map((t) => Number(t)).filter((n) => Number.isInteger(n) && n > 0);
  return [...new Set(days)].sort((a, b) => b - a);
}

export function formatLeadDays(days: number[] | undefined): string {
  return (days ?? []).join(', ');
}

/** Sums principal and outstanding (minor units) of loan/mortgage contracts in CHF; other currencies are skipped. */
export function sumLoans(list: ContractModel[]): { principal: number; outstanding: number } {
  return (list ?? [])
    .filter((c) => !!c.loan && (c.loan.principal?.currency ?? 'CHF') === 'CHF')
    .reduce((acc, c) => ({
      principal: acc.principal + (c.loan?.principal?.amount ?? 0),
      outstanding: acc.outstanding + (c.loan?.outstanding?.amount ?? 0),
    }), { principal: 0, outstanding: 0 });
}

const CYCLES_PER_YEAR: Record<string, number> = { monthly: 12, quarterly: 4, yearly: 1 };

/**
 * The contract's price for the list: per year for a recurring price, the plain amount for a one-off.
 * The cycle is the contract's `billingCycle` (subscriptions), else the price's own periodicity;
 * anything that is not monthly/quarterly/yearly counts as one-off. undefined = no price.
 */
export function yearlyOrOncePrice(c: ContractModel): { amount: number; currency: string; once: boolean } | undefined {
  const value = c.value;
  if (!value) return undefined;
  const cycle = c.billingCycle || value.periodicity || '';
  const perYear = CYCLES_PER_YEAR[cycle];
  return perYear
    ? { amount: value.amount * perYear, currency: value.currency ?? 'CHF', once: false }
    : { amount: value.amount, currency: value.currency ?? 'CHF', once: true };
}

export type ContractSortField = 'name' | 'type' | 'state' | 'deadline' | 'price';

/**
 * The contract list in header-click order. `type` sorts by the shown label, `state` by the
 * lifecycle (draft → ended), `price` by the yearly-or-one-off amount (currencies are not
 * converted). A missing deadline or price sorts last in either direction.
 */
export function sortContracts(
  list: ContractModel[], field: ContractSortField, asc: boolean, typeLabel: (c: ContractModel) => string = (c) => c.contractType,
): ContractModel[] {
  const dir = asc ? 1 : -1;
  const text = (a: string, b: string): number => a.localeCompare(b, 'de', { sensitivity: 'base' });
  const optional = <T>(a: T | undefined, b: T | undefined, cmp: (x: T, y: T) => number): number => {
    if (a === undefined && b === undefined) return 0;
    if (a === undefined) return 1;
    if (b === undefined) return -1;
    return dir * cmp(a, b);
  };
  const compare = (a: ContractModel, b: ContractModel): number => {
    switch (field) {
      case 'type': return dir * text(typeLabel(a), typeLabel(b));
      case 'state': return dir * (CONTRACT_STATES.indexOf(a.state) - CONTRACT_STATES.indexOf(b.state));
      case 'deadline': return optional(a.nextDeadline || undefined, b.nextDeadline || undefined, text);
      case 'price': return optional(yearlyOrOncePrice(a)?.amount, yearlyOrOncePrice(b)?.amount, (x, y) => x - y);
      default: return dir * text(a.name ?? '', b.name ?? '');
    }
  };
  return [...(list ?? [])].sort((a, b) => compare(a, b) || text(a.name ?? '', b.name ?? ''));
}
