import { test } from 'node:test';
import assert from 'node:assert/strict';

import { itemFromLegacyListing } from './backfill-marketplace-items.logic.mjs';

const LISTING = { title: 'Empacher Einer', tenants: ['scs'], properties: [{ key: 'Marke', value: 'Empacher' }, { key: 'Bandung', value: 'links' }] };

test('the brand property becomes the brand, the rest goes into data', () => {
  const r = itemFromLegacyListing('L1', LISTING);
  assert.equal(r.item.brand, 'Empacher');
  assert.deepEqual(r.item.data, [{ key: 'Bandung', value: 'links' }]);
  assert.equal(r.item.type, 'marketplace');
  assert.equal(r.item.name, 'Empacher Einer');
  assert.deepEqual(r.item.tenants, ['scs']);
  assert.equal(r.item.okey, undefined, 'okey is the document id, never a field');
  assert.equal(r.item.index, 'n:Empacher Einer t:marketplace');
  assert.deepEqual(r.listingPatch, { resourceKey: 'L1', removeProperties: true });
});

test('a listing that already has a resourceKey is skipped (idempotent)', () => {
  assert.equal(itemFromLegacyListing('L1', { ...LISTING, resourceKey: 'L1' }), undefined);
  assert.equal(itemFromLegacyListing('L1', { ...LISTING, resourceKey: 'rBoat' }), undefined);
});

test('a listing without properties still gets an item named after its title', () => {
  const r = itemFromLegacyListing('L2', { title: 'Ruder', tenants: ['scs'] });
  assert.equal(r.item.name, 'Ruder');
  assert.equal(r.item.brand, '');
  assert.deepEqual(r.item.data, []);
});

test('brand matches case-insensitively, "brand" too', () => {
  const r = itemFromLegacyListing('L3', { title: 'x', tenants: ['scs'], properties: [{ key: 'BRAND', value: 'Filippi' }] });
  assert.equal(r.item.brand, 'Filippi');
  assert.deepEqual(r.item.data, []);
});
