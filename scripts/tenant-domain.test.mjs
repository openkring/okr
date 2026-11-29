import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildZoneRecords, diffRecords, orderAction, dkimMissing, resolveOrderAction, DKIM_PLACEHOLDER } from './tenant-domain.logic.mjs';

const BASE = {
  domain: 'example.ch',
  websiteIps: ['199.36.158.100'],
  appTarget: 'example-app.web.app',
  hostingTxt: 'hosting-site=example-website',
};
const spf = (recs) => recs.find((r) => r.type === 'TXT' && r.source === '' && r.target.startsWith('v=spf1'));

test('buildZoneRecords: website, app and mail records', () => {
  const recs = buildZoneRecords({ ...BASE, mailtrap: false });
  assert.deepEqual(recs.filter((r) => r.type === 'A').map((r) => [r.source, r.target]), [['', '199.36.158.100']]);
  assert.ok(recs.some((r) => r.type === 'CNAME' && r.source === 'www' && r.target === 'example.ch.'));
  assert.ok(recs.some((r) => r.type === 'CNAME' && r.source === 'app' && r.target === 'example-app.web.app.'));
  assert.ok(recs.some((r) => r.type === 'TXT' && r.source === '' && r.target === 'hosting-site=example-website'));
  assert.ok(recs.some((r) => r.type === 'MX' && r.source === ''));
  assert.ok(recs.some((r) => r.type === 'TXT' && r.source === '_dmarc' && r.target.startsWith('v=DMARC1; p=quarantine')));
  assert.ok(recs.every((r) => Number.isInteger(r.ttl) && r.ttl >= 60 && r.ttl <= 86400));
});

test('buildZoneRecords: SPF without Mailtrap has no Mailtrap include', () => {
  const t = spf(buildZoneRecords({ ...BASE, mailtrap: false })).target;
  assert.match(t, /include:spf\.infomaniak\.ch/);
  assert.doesNotMatch(t, /mailtrap/);
});

test('buildZoneRecords: SPF with Mailtrap carries the include', () => {
  const t = spf(buildZoneRecords({ ...BASE, mailtrap: true })).target;
  assert.match(t, /include:spf\.infomaniak\.ch/);
  assert.match(t, /include:_spf\.smtp\.mailtrap\.live/);
});

test('buildZoneRecords: dkim record only when given', () => {
  assert.ok(!buildZoneRecords({ ...BASE }).some((r) => r.source.endsWith('_domainkey')));
  const withDkim = buildZoneRecords({ ...BASE, dkim: { selector: 'sel', value: 'v=DKIM1; k=rsa; p=abc' } });
  assert.ok(withDkim.some((r) => r.source === 'sel._domainkey' && r.type === 'TXT'));
});

test('dkimMissing: flags absent, boolean, empty or placeholder count as missing', () => {
  assert.equal(dkimMissing({}), true);
  assert.equal(dkimMissing({ 'dkim-selector': 'sel' }), true);
  assert.equal(dkimMissing({ 'dkim-selector': true, 'dkim-value': 'v' }), true);
  assert.equal(dkimMissing({ 'dkim-selector': 'sel', 'dkim-value': DKIM_PLACEHOLDER }), true);
  assert.equal(dkimMissing({ 'dkim-selector': '', 'dkim-value': 'v=DKIM1' }), true);
  assert.equal(dkimMissing({ 'dkim-selector': 'sel', 'dkim-value': 'v=DKIM1; p=abc' }), false);
});

test('diffRecords: throws on a wanted record outside every managed slot', () => {
  assert.throws(() => diffRecords([], [{ type: 'TXT', source: '', target: 'something-else', ttl: 3600 }]), /managed slot/);
  assert.throws(() => diffRecords([], [{ type: 'AAAA', source: '', target: '::1', ttl: 3600 }]), /managed slot/);
});

test('diffRecords: leaves unrelated TXT and unmanaged types untouched', () => {
  const wanted = buildZoneRecords({ ...BASE });
  const current = [
    { id: 1, type: 'TXT', source: '', target: 'google-site-verification=abc', ttl: 3600 },
    { id: 2, type: 'NS', source: '', target: 'ns1.infomaniak.ch.', ttl: 3600 },
    { id: 3, type: 'A', source: '', target: '199.36.158.100', ttl: 3600 },
  ];
  const d = diffRecords(current, wanted);
  assert.deepEqual(d.remove, []);
  assert.ok(!d.add.some((r) => r.type === 'A'), 'matching A is not re-added');
  assert.ok(d.add.some((r) => r.type === 'MX'));
  assert.deepEqual(d.update, []);
});

test('diffRecords: stale A is removed, changed SPF is updated in place, trailing dot ignored', () => {
  const wanted = buildZoneRecords({ ...BASE });
  const current = [
    { id: 10, type: 'CNAME', source: 'www', target: 'example.ch', ttl: 3600 },
    { id: 11, type: 'A', source: '', target: '1.2.3.4', ttl: 3600 },
    { id: 12, type: 'TXT', source: '', target: 'v=spf1 include:old.example -all', ttl: 3600 },
  ];
  const d = diffRecords(current, wanted);
  assert.ok(!d.update.some((u) => u.id === 10) && !d.add.some((r) => r.source === 'www'));
  assert.deepEqual(d.remove.map((r) => r.id), [11]);
  assert.deepEqual(d.update.map((u) => u.id), [12]);
});

test('diffRecords: a changed CNAME target is an update with the record id', () => {
  const wanted = buildZoneRecords({ ...BASE });
  const d = diffRecords([{ id: 20, type: 'CNAME', source: 'app', target: 'other.web.app.', ttl: 3600 }], wanted);
  assert.deepEqual(d.update.map((u) => [u.id, u.target]), [[20, 'example-app.web.app.']]);
});

test('orderAction: available -> register, taken -> transfer, else unavailable', () => {
  assert.equal(orderAction({ is_available: 'true', need_transfer: 'false', status: 'available' }), 'register');
  assert.equal(orderAction({ is_available: true, need_transfer: false }), 'register');
  assert.equal(orderAction({ is_available: 'false', need_transfer: 'true', status: 'unavailable' }), 'transfer');
  assert.equal(orderAction({ is_available: 'false', need_transfer: 'false' }), 'unavailable');
  assert.equal(orderAction({ is_available: 'true', need_transfer: 'false', is_premium: 'true' }), 'unavailable');
});

test('resolveOrderAction: --retry skips the check result and reads --transfer', () => {
  assert.equal(resolveOrderAction({ retry: true }, undefined), 'register');
  assert.equal(resolveOrderAction({ retry: true, transfer: true }, undefined), 'transfer');
  assert.equal(resolveOrderAction({}, { is_available: 'true' }), 'register');
  assert.equal(resolveOrderAction({}, { need_transfer: 'true' }), 'transfer');
});
