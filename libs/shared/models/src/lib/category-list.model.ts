import { DEFAULT_CURRENCY, DEFAULT_INDEX, DEFAULT_KEY, DEFAULT_MSTATE, DEFAULT_NAME, DEFAULT_NOTES, DEFAULT_PERIODICITY, DEFAULT_PRICE, DEFAULT_TAGS, DEFAULT_TENANTS } from '@okr/shared-constants';
import { OkrModel, NamedModel, PersistedModel, SearchableModel, TaggedModel } from './base.model';

/**
 * A category (CategoryList) consists of some metadata and a list of items.
 * The metadata is used to describe the category.
 * The items are the selectable labels that are shown in the UI
 *
 * This enables to save categories in the database and make them dynamically adjustable by the user.
 * The categories are defined as types/interfaces instead of using enums.
 *
 * If i18n is not defined, name is shown as the label.
 * Otherwise, '${i18n}.${name}.${item.name}.label' is translated and shown as the label —
 * where i18n already carries the leading '@' scope prefix (e.g. '@task/feature'). See getItemLabel.
 */
export class CategoryListModel implements OkrModel, NamedModel, PersistedModel, SearchableModel, TaggedModel {
  okey = DEFAULT_KEY;
  name = DEFAULT_NAME;
  tags = DEFAULT_TAGS;
  isArchived = false;
  tenants: string[] = DEFAULT_TENANTS;
  index = DEFAULT_INDEX;

  i18n = '';
  translateItems = false;
  notes = DEFAULT_NOTES;
  items: CategoryItemModel[] = [];
  hasAbbreviation = false;

  constructor(tenantId: string) {
    this.tenants = [tenantId];
  }
}

export class CategoryItemModel {
  name = DEFAULT_NAME;
  icon = '';
  color? = '';
  abbreviation? = '';
  state? = DEFAULT_MSTATE;
  price? = DEFAULT_PRICE;
  currency? = DEFAULT_CURRENCY;
  periodicity? = DEFAULT_PERIODICITY;
  // household_type only (spec 1.168 §5.1): fixed fee cap in CHF; unset = no cap
  feeCap?: number;
  feeCapOnlyMembershipFee?: boolean; // default on: cap limited to the yearly membership fee; off = whole invoice total
  // rebate_reason only: the invoice position name of the rebate (printed as is); unset = the built-in label or «Rabatt»
  invoiceLabel?: string;
  // rebate_reason only: the usage of the fee position the rebate reduces (e.g. 'boatPlaceRental'); unset = 'membershipFee'
  reduces?: string;

  constructor(name: string, icon: string, abbreviation?: string, state?: string, price?: number, currency?: string, periodicity?: string) {
    this.name = name;
    this.icon = icon;
    this.color = undefined;
    this.abbreviation = abbreviation;
    this.state = state;
    this.price = price;
    this.currency = currency;
    this.periodicity = periodicity;
  }
}

export const CategoryCollection = 'categories';
export const CategoryModelName = 'category';

