import {
  BILLING_CYCLES, CategoryItemModel, CategoryListModel, Confidentiality, CONTRACT_STATES, COST_SEGMENTS, COST_SOURCES, CONTRACT_TYPES, ContractParty, LoanTerms, NoticeAnchor, NoticePeriod,
} from '@okr/shared-models';

/** Option catalogues for the contract form's selects (the ids are stored, the labels are i18n). */
export const CONFIDENTIALITY_LEVELS: Confidentiality[] = ['internal', 'confidential', 'strictlyConfidential'];
export const PARTY_ROLES: ContractParty['role'][] = ['internal', 'counterparty', 'guarantor'];
export const NOTICE_UNITS: NoticePeriod['unit'][] = ['days', 'weeks', 'months'];
export const NOTICE_ANCHORS: NoticeAnchor[] = ['anytime', 'monthEnd', 'quarterEnd', 'yearEnd', 'contractEnd'];
export const LOAN_DIRECTIONS: LoanTerms['direction'][] = ['borrowed', 'lent'];
export const REPAYMENT_KINDS: LoanTerms['repayment'][] = ['bullet', 'linear', 'annuity', 'onDemand'];

/** Subscription («Abo») selects: the catalogues live in shared-models, the form lists them as plain strings. */
export const SUBSCRIPTION_SEGMENTS: string[] = COST_SEGMENTS;
export const SUBSCRIPTION_COST_SOURCES: string[] = COST_SOURCES;
export const SUBSCRIPTION_BILLING_CYCLES: string[] = BILLING_CYCLES;
/** Currencies a plan price can be entered in (ISO 4217; stored on `value.currency`, shown as the code). */
export const SUBSCRIPTION_CURRENCIES: string[] = ['CHF', 'USD', 'EUR'];
/** Form-only stand-in for «no processor of personal data» (stored as ''), so the select never holds ''. */
export const NO_PROCESSOR = 'none';

/** i18n scope of the code-built filter categories below (labels at `<scope>.<name>.<item>.label`). */
const CONTRACT_FILTER_SCOPE = '@business/contract/util';

/**
 * The list's type and state filters, built in code rather than read from `categories` (like the
 * ticket pickers): item `name` is the stored id the store filters on, never a translated label.
 */
export function contractTypeFilterCategory(tenantId: string): CategoryListModel {
  return filterCategory(tenantId, 'filterType', CONTRACT_TYPES);
}

export function contractStateFilterCategory(tenantId: string): CategoryListModel {
  return filterCategory(tenantId, 'filterState', CONTRACT_STATES);
}

function filterCategory(tenantId: string, name: string, ids: readonly string[]): CategoryListModel {
  const category = new CategoryListModel(tenantId);
  category.name = name;
  category.i18n = CONTRACT_FILTER_SCOPE;
  category.translateItems = true;
  category.items = ids.map((id) => new CategoryItemModel(id, ''));
  return category;
}
