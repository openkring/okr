/**
 * Pure logic of backfill-marketplace-items.mjs (spec 1.183 D11): turns a phase A listing with legacy
 * `properties` into its own item (`resources/<listing okey>`, type `marketplace`).
 */

const BRAND_KEY = /^(brand|marke)$/i;

/** Mirrors addIndexElement / getResourceIndex (name, type, subType). */
function resourceIndex(name, type, subType) {
  return [['n', name], ['t', type], ['st', subType]]
    .filter(([, v]) => v && !(v.length === 1 && v.startsWith(' ')))
    .map(([k, v]) => `${k}:${v}`)
    .join(' ');
}

/**
 * The item of a legacy listing and the marker for its listing patch, or undefined when the listing already has
 * a `resourceKey` (own or linked) — that makes the backfill idempotent. The runner turns
 * `removeProperties` into `FieldValue.delete()`. The item carries no `okey`: it is the document id.
 */
export function itemFromLegacyListing(listingKey, listing) {
  if (listing.resourceKey) return undefined;
  const properties = Array.isArray(listing.properties) ? listing.properties : [];
  const brand = properties.find((p) => BRAND_KEY.test(p.key ?? ''));
  const name = listing.title ?? '';
  const item = {
    tenants: [...(listing.tenants ?? [])],
    isArchived: listing.isArchived === true,
    name,
    index: resourceIndex(name, 'marketplace', ''),
    tags: '',
    description: '',
    type: 'marketplace',
    subType: '',
    usage: '',
    currentValue: 0,
    load: '',
    weight: 0,
    color: '',
    brand: brand ? String(brand.value ?? '') : '',
    model: '',
    id: '',
    seats: 0,
    length: 0,
    width: 0,
    height: 0,
    data: properties.filter((p) => p !== brand).map((p) => ({ key: p.key, value: p.value })),
    tripAlert: '',
    hasCox: false,
  };
  return { item, listingPatch: { resourceKey: listingKey, removeProperties: true } };
}
