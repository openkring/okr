import assert from 'node:assert/strict';
import { test } from 'node:test';

import { leadingKey, parseArgs, planActivities, rewritePayload } from './migrate-prospect-address-activities-1192.logic.mjs';

const prospectAddress = { parentKey: 'prospect.P1', addressChannel: 'email' };
const personAddress = { parentKey: 'person.K1', addressChannel: 'email' };

test('leadingKey: the text before the first colon', () => {
  assert.equal(leadingKey('A1: email/anna@x.ch'), 'A1');
  assert.equal(leadingKey('A1: email = anna@x.ch'), 'A1');
  assert.equal(leadingKey(': email/anna@x.ch'), '');
  assert.equal(leadingKey('no colon'), '');
  assert.equal(leadingKey(undefined), '');
});

test('rewritePayload: create / delete format of a prospect address → parentKey and channel only', () => {
  assert.equal(rewritePayload('A1: email/anna@x.ch', prospectAddress), 'prospect.P1: email');
});

test('rewritePayload: update format → parentKey and channel only', () => {
  assert.equal(rewritePayload('A1: email = anna@x.ch', prospectAddress), 'prospect.P1: email');
});

test('rewritePayload: a favourite toggle keeps its value-free detail', () => {
  assert.equal(rewritePayload('A1: email = fav disabled', prospectAddress), 'prospect.P1: email = fav disabled');
  assert.equal(rewritePayload('A1: email = fav disabled (superseded by A2)', prospectAddress), 'prospect.P1: email = fav disabled (superseded by A2)');
});

test('rewritePayload: the channel comes from the address doc', () => {
  assert.equal(rewritePayload('A1: phone/+41 79 000 00 00', { parentKey: 'prospect.P1', addressChannel: 'phone' }), 'prospect.P1: phone');
});

test('rewritePayload: leaves member addresses, missing addresses and the new format alone (idempotent)', () => {
  assert.equal(rewritePayload('A1: email/anna@x.ch', personAddress), null);
  assert.equal(rewritePayload('A1: email/anna@x.ch', undefined), null);
  assert.equal(rewritePayload('prospect.P1: email', prospectAddress), null);
  assert.equal(rewritePayload('A1: email/anna@x.ch', { parentKey: '', addressChannel: 'email' }), null);
});

test('planActivities: rewrites, skips and reports unresolved keys', () => {
  const activities = [
    { id: 'x1', payload: 'A1: email/anna@x.ch' },
    { id: 'x2', payload: 'prospect.P1: email' },
    { id: 'x3', payload: 'A2: email/member@x.ch' },
    { id: 'x4', payload: 'A9: email/gone@x.ch' },
    { id: 'x5', payload: 'weird' },
  ];
  const addresses = new Map([['A1', prospectAddress], ['A2', personAddress]]);
  const plan = planActivities(activities, addresses);
  assert.deepEqual(plan.updates, [{ id: 'x1', payload: 'prospect.P1: email' }]);
  assert.equal(plan.skipped, 3);
  assert.deepEqual(plan.unresolved, ['x4']);
});

test('planActivities: a second run has nothing to do', () => {
  const addresses = new Map([['A1', prospectAddress]]);
  const first = planActivities([{ id: 'x1', payload: 'A1: email/anna@x.ch' }], addresses);
  const second = planActivities(first.updates, addresses);
  assert.deepEqual(second.updates, []);
});

test('parseArgs: dry run by default, --apply writes, anything else is an error', () => {
  assert.deepEqual(parseArgs([]), { apply: false });
  assert.deepEqual(parseArgs(['--apply']), { apply: true });
  assert.ok(parseArgs(['--force']).error);
});
