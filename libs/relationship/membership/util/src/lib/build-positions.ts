import type {
  FeePositionRule, FeeScheduleEntry, MemberFeePosition, MembershipModel,
} from '@okr/shared-models';
import { proRataDescription, proRataMonths } from '@okr/shared-util-core';

/** Everything the derivation needs that is not on the membership itself. */
export interface FeeContext {
  hasLocker: boolean;
  currentYear: number;
  /** category-list name -> category -> price, flattened by the caller from the category lists. */
  categoryLists: Record<string, Record<string, number>>;
  /** the org's own price list (`OrgModel.membershipCategoryKey`), used when a rule names none */
  defaultCategoryList?: string;
}

const FLAGS: Record<string, (m: MembershipModel, ctx: FeeContext) => boolean> = {
  hasLocker: (_m, ctx) => ctx.hasLocker,
};

const RULES: Record<string, (m: MembershipModel, ctx: FeeContext) => boolean> = {
  // Joined this calendar year and older than 25. The previous implementation read `birthYear`
  // out of `dateOfEntry`, which made the age test `0 > 25` and meant the entry fee was never
  // charged to anybody (design §2.3). An unparseable birth year yields NaN and returns false,
  // which keeps the safe, non-charging direction.
  newMemberOver25: (m, ctx) => {
    const entryYear = parseInt(m.dateOfEntry.substring(0, 4), 10);
    const birthYear = parseInt(m.memberBirthYear, 10);
    return entryYear === ctx.currentYear && (ctx.currentYear - birthYear) > 25;
  },
};

/** The price of `category` in the rule's price list (the org's own list when the rule names none); 0 when unknown. */
export function categoryPrice(
  rule: Pick<FeePositionRule, 'categoryList'>, category: string,
  categoryLists: Record<string, Record<string, number>>, defaultCategoryList?: string,
): number {
  return categoryLists[rule.categoryList || defaultCategoryList || '']?.[category] ?? 0;
}

function amountOf(rule: FeePositionRule, membership: MembershipModel, ctx: FeeContext): number {
  switch (rule.source) {
    case 'category':
      return categoryPrice(rule, membership.category, ctx.categoryLists, ctx.defaultCategoryList);
    case 'flag':
      return FLAGS[rule.flag ?? '']?.(membership, ctx) ? (rule.amount ?? 0) : 0;
    case 'rule':
      return RULES[rule.rule ?? '']?.(membership, ctx) ? (rule.amount ?? 0) : 0;
    case 'manual':
      return rule.amount ?? 0;
    default:
      return 0;
  }
}

/**
 * Derive one member's fee positions from a year's schedule. Pure: no services, no Firestore.
 * Replaces the hardcoded body of the old `convertMembershipToFee`.
 */
export function buildPositions(
  membership: MembershipModel,
  schedule: FeeScheduleEntry,
  ctx: FeeContext,
): MemberFeePosition[] {
  // `bexioAccountId` is spread in only when the rule carries one: an explicit `undefined` field
  // is rejected by Firestore on write, and an unseeded schedule simply has no Bexio id yet.
  return schedule.positions.map(rule => {
    const base: MemberFeePosition = {
      key: rule.key,
      usage: rule.usage,
      type: rule.type,
      label: rule.label,
      amount: amountOf(rule, membership, ctx),
      accountKey: rule.accountKey ?? '',
      vatCodeKey: rule.vatCodeKey ?? '',
      ...(rule.bexioAccountId === undefined ? {} : { bexioAccountId: rule.bexioAccountId }),
    };
    if (!rule.proRata) return base;
    // A pro-rata rule always records its yearly price, so the row editor can rescale it later.
    // 0 months (a member outside the year) is billed like a full year: such a row should not exist.
    const months = proRataMonths(membership.dateOfEntry, membership.dateOfExit, ctx.currentYear);
    return applyProRata({ ...base, yearlyAmount: base.amount }, months === 0 ? 12 : months);
  });
}

// moved to shared-util-core so the invoice fee picker can share them without pulling in this lib
export { proRataDescription, proRataMonths };

/**
 * Rescale a position to `months` of its yearly price, in whole francs (spec 1.79 P3). 12 or more
 * restores the full year and REMOVES months and text — the keys are dropped, not set to undefined,
 * because Firestore rejects undefined fields. A zero yearly price stays 0 without text.
 */
export function applyProRata(p: MemberFeePosition, months: number): MemberFeePosition {
  const yearly = p.yearlyAmount ?? p.amount;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { proRataMonths: _months, description: _text, ...rest } = p;
  if (months >= 12 || yearly === 0) return { ...rest, yearlyAmount: yearly, amount: yearly };
  return { ...rest, yearlyAmount: yearly, amount: Math.round(yearly * months / 12),
    proRataMonths: months, description: proRataDescription(months, yearly) };
}

/**
 * The built-in label of a rebate position, per reason — the fallback when the tenant's `rebate_reason`
 * category item carries no `invoiceLabel`. German on purpose: the label becomes the invoice position
 * name and is printed on the invoice as is, so it must be text, not an i18n key.
 * `custom` and an unknown or empty reason fall back to «Rabatt».
 */
export const REBATE_REASON_LABELS: Record<string, string> = {
  edu: 'Ausbildungsrabatt',
  family: 'Familienrabatt',
  hardship: 'Härtefall',
  support: 'Skiff für Leistungssport',
  custom: 'Rabatt',
};

/**
 * The built-in usage of the position a rebate reduces — the fallback when the tenant's `rebate_reason`
 * item carries no `reduces`. A `support` rebate waives the skiff rental (the private skiff is lent to
 * the Leistungssport team); every other reason reduces the membership fee.
 */
const REBATE_REDUCES: Record<string, string> = { support: 'boatPlaceRental' };

/** The part of a `rebate_reason` category item that shapes the rebate position. */
export interface RebateReasonItem { name: string; invoiceLabel?: string; reduces?: string }

/**
 * The items of the tenant's `rebate_reason` category list among `lists` (any category docs): archived
 * lists are ignored, a list of the tenant wins over a shared one. [] when the tenant has none — the
 * built-in labels then apply.
 */
export function rebateReasonItems(
  lists: readonly { name?: string; tenants?: string[]; isArchived?: boolean; items?: RebateReasonItem[] }[], tenantId: string,
): RebateReasonItem[] {
  const candidates = lists.filter(l => l.name === 'rebate_reason' && l.isArchived !== true);
  const list = candidates.find(l => (l.tenants ?? []).includes(tenantId)) ?? candidates[0];
  return list?.items ?? [];
}

/**
 * The per-member rebate as a fee position, or `undefined` when there is none. This is NOT a
 * schedule rule and therefore deliberately not part of `buildPositions`: `rebate`/`rebateReason`
 * are a manual override a treasurer sets on ONE membership, while `buildPositions` is pure over
 * (membership, schedule, ctx) and must stay reproducible from the year's price list alone.
 *
 * The rebate is booked as a revenue reduction on the account of the position it reduces (see
 * `REBATE_REDUCES`), falling back to the first position that has an account. Without an account
 * `postMemberFees` skips the whole member (`unbookablePositions`). Kept when the amount is zero
 * but a reason is set — the reason is information the treasurer entered.
 *
 * `reasons` are the items of the tenant's `rebate_reason` category list: an item's `invoiceLabel` and
 * `reduces` win over the built-in tables, so each tenant can define its own reasons. A tenant-defined
 * reason without an `invoiceLabel` prints its own name (it is written in plain words in the list).
 */
export function rebatePosition(rebate: number, rebateReason: string, positions: MemberFeePosition[] = [], reasons: RebateReasonItem[] = []): MemberFeePosition | undefined {
  const amount = Number(rebate) || 0;
  const reason = rebateReason === 'none' ? '' : (rebateReason ?? '');
  if (amount === 0 && reason.length === 0) return undefined;
  const item = reason.length > 0 ? reasons.find(r => r.name === reason) : undefined;
  const usage = nonEmpty(item?.reduces) ?? REBATE_REDUCES[reason] ?? 'membershipFee';
  const withAccount = positions.filter(p => p.type !== 'rebate' && (p.accountKey ?? '').length > 0);
  const target = withAccount.find(p => p.usage === usage) ?? withAccount[0];
  return { key: 'rebate', usage: 'other', type: 'rebate', label: nonEmpty(item?.invoiceLabel) ?? REBATE_REASON_LABELS[reason] ?? nonEmpty(item?.name) ?? 'Rabatt',
    amount, accountKey: target?.accountKey ?? '', vatCodeKey: '' };
}

function nonEmpty(value: string | undefined): string | undefined {
  const v = (value ?? '').trim();
  return v.length > 0 ? v : undefined;
}

/** Σ of every non-rebate position minus Σ of every rebate position. */
export function getFeeTotal(positions: MemberFeePosition[]): number {
  return positions.reduce((sum, p) => p.type === 'rebate' ? sum - p.amount : sum + p.amount, 0);
}
