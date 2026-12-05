import { LegacyListing, ListingModel, MarketplaceBoardModel, MarketplaceItemType, ResourceModel } from '@okr/shared-models';

/** Resolved labels of the fixed item rows (store-driven i18n). */
export interface ItemRowLabels {
  brand: string;
  model: string;
  size: string;
  weight: string;
}

/** The listing's own item (spec 1.183 §6.9, D11): `resources/<listing okey>`, type `marketplace`. */
export function newMarketplaceItem(listing: ListingModel): ResourceModel {
  const item = new ResourceModel(listing.tenants[0] ?? '');
  item.okey = listing.okey;
  item.subType = '';
  item.usage = '';
  item.data = [];
  return syncItemWithListing(item, listing);
}

/** Copies what the item takes from its listing (name, tenants, type); keeps every item field. */
export function syncItemWithListing(item: ResourceModel, listing: ListingModel): ResourceModel {
  return { ...item, name: listing.title, tenants: [...listing.tenants], type: MarketplaceItemType };
}

function propertyRows(board: MarketplaceBoardModel, values: { key: string; value: unknown }[] | undefined): { key: string; value: string }[] {
  return (board.propertyFields ?? []).map((key) => ({ key, value: String(values?.find((p) => p.key === key)?.value ?? '') }));
}

/**
 * Detail rows of a listing's item: brand, model, size (l × w × h cm), weight (kg), then the board's property fields.
 * Without an item, the legacy `listing.properties` in board order. Empty values are left out.
 */
export function itemDetailRows(
  item: ResourceModel | undefined,
  board: MarketplaceBoardModel,
  listing: LegacyListing,
  labels: ItemRowLabels,
): { key: string; value: string }[] {
  if (!item) return propertyRows(board, listing.properties).filter((row) => row.value.length > 0);
  const size = [item.length, item.width, item.height].filter((v) => (v ?? 0) > 0).join(' × ');
  const rows = [
    { key: labels.brand, value: item.brand ?? '' },
    { key: labels.model, value: item.model ?? '' },
    { key: labels.size, value: size ? `${size} cm` : '' },
    { key: labels.weight, value: (item.weight ?? 0) > 0 ? `${item.weight} kg` : '' },
    ...propertyRows(board, item.data),
  ];
  return rows.filter((row) => row.value.length > 0);
}
