import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { errorKey, MAX_ATTEMPTS, migrateDoc, NOTIFICATION_CHANNELS, planNotifications, updateArgs } from './migrate-notification-settings.logic.mjs';

const SOURCES = Object.keys(NOTIFICATION_CHANNELS);
const DEFAULT = Object.fromEntries(SOURCES.map((source) => [source, NOTIFICATION_CHANNELS[source].filter((c) => c !== 'post')]));

test('the copy of sources and channels matches the model', () => {
  const model = readFileSync(new URL('../libs/shared/models/src/lib/notification-settings.model.ts', import.meta.url), 'utf8');
  const lists = {};
  for (const [, name, items] of model.matchAll(/^const (\w+): readonly DeliveryChannel\[\] = \[(.*)\];$/gm)) {
    lists[name] = [...items.matchAll(/DeliveryChannel\.(\w+)/g)].map(([, channel]) => channel.toLowerCase());
  }
  const table = model.match(/NOTIFICATION_CHANNELS[^=]*= \{([\s\S]*?)\n\};/)[1];
  const expected = [...table.matchAll(/^\s*(\w+): (\w+),$/gm)].map(([, source, list]) => [source, lists[list]]);
  assert.equal(expected.length, 14);
  assert.deepEqual(Object.entries(NOTIFICATION_CHANNELS), expected);
});

test('email only: the news choice carries over, chat stays in-app', () => {
  const plan = planNotifications({ newsDelivery: ['email'], invoiceDelivery: ['email'] });
  assert.deepEqual(plan.invitation, ['email']);
  assert.deepEqual(plan.news, ['email']);
  assert.deepEqual(plan.invoice, ['email']);
  assert.deepEqual(plan.chat, ['email', 'chat']);
  assert.deepEqual(plan.task, ['chat']);
});

test('post stays where it is offered only', () => {
  const plan = planNotifications({ newsDelivery: ['post', 'email', 'chat'] });
  assert.deepEqual(plan.news, ['post', 'email', 'chat']);
  assert.deepEqual(plan.event, ['email', 'chat']);
});

test('post only switches the electronic sources off', () => {
  const plan = planNotifications({ newsDelivery: ['post'] });
  assert.deepEqual(plan.event, []);
  assert.deepEqual(plan.chat, ['chat']);
});

test('in-app only', () => {
  const plan = planNotifications({ newsDelivery: ['chat'], invoiceDelivery: ['chat'] });
  assert.deepEqual(plan.journal, ['chat']);
  assert.deepEqual(plan.chat, ['chat']);
  assert.deepEqual(plan.invoice, ['chat']);
});

test('an empty list and a missing field give the default', () => {
  assert.deepEqual(planNotifications({ newsDelivery: [], invoiceDelivery: [] }), DEFAULT);
  assert.deepEqual(planNotifications({}), DEFAULT);
});

test('the old numbers read as toDeliveryChannels reads them', () => {
  for (const [number, channels] of [[0, ['post']], [1, ['email']], [2, ['email']], [3, ['email']], [4, ['chat']]]) {
    const plan = planNotifications({ newsDelivery: number, invoiceDelivery: number });
    assert.deepEqual(plan.news, channels, `news ${number}`);
    assert.deepEqual(plan.invoice, channels, `invoice ${number}`);
  }
  assert.deepEqual(planNotifications({ newsDelivery: 9 }), DEFAULT);
  assert.deepEqual(planNotifications({ newsDelivery: 'post' }).news, ['post']);
});

test('a full map plans nothing, so a second run is a no-op', () => {
  assert.equal(planNotifications({ notifications: planNotifications({ newsDelivery: ['email'] }) }), undefined);
});

test('only the missing sources are planned, an empty list is a choice', () => {
  const plan = planNotifications({ notifications: { task: [] } });
  assert.deepEqual(Object.keys(plan), SOURCES.filter((source) => source !== 'task'));
});

test('a stored value that is no list counts as missing', () => {
  assert.deepEqual(planNotifications({ notifications: { task: 'chat' } }).task, ['chat']);
  assert.deepEqual(planNotifications({ notifications: null }), DEFAULT);
});

test('an invoice is never in-app alone while chat is not in-app', () => {
  assert.deepEqual(planNotifications({ invoiceDelivery: ['chat'], notifications: { chat: ['email'] } }).invoice, ['email', 'chat']);
});

test('the update names one path per source and ends with the precondition', () => {
  assert.deepEqual(updateArgs({ task: ['chat'], news: [] }, 't1', (source) => `notifications.${source}`), [
    'notifications.task', ['chat'], 'notifications.news', [], { lastUpdateTime: 't1' },
  ]);
});

const stale = () => Object.assign(new Error('the document moved on'), { code: 9 });

/** A doc reference whose `get` returns the given later states, one per call. */
function fakeSnapshot(data, ...later) {
  const ref = { get: async () => snapshot(later.shift()) };
  const snapshot = (state, updateTime = state) => ({ ref, exists: state !== undefined, updateTime, data: () => state });
  return snapshot(data);
}

function fakeStore(...failures) {
  const log = [];
  return {
    log,
    backup: (data) => log.push(['backup', data]),
    write: async (ref, plan, updateTime) => {
      log.push(['write', plan, updateTime]);
      const failure = failures.shift();
      if (failure) throw failure;
    },
  };
}

test('a write is backed up first and carries the update time of the read', async () => {
  const data = { newsDelivery: ['email'] };
  const store = fakeStore();
  const result = await migrateDoc(fakeSnapshot(data), store);
  assert.equal(result.data, data);
  assert.deepEqual(store.log, [['backup', data], ['write', planNotifications(data), data]]);
});

test('a stale read is read again, planned again and backed up again', async () => {
  const first = { newsDelivery: ['email', 'chat'] };
  const second = { newsDelivery: ['email'] };
  const store = fakeStore(stale());
  const result = await migrateDoc(fakeSnapshot(first, second), store);
  assert.equal(result.data, second);
  assert.deepEqual(result.plan.invitation, ['email']);
  assert.deepEqual(store.log.slice(2), [['backup', second], ['write', planNotifications(second), second]]);
});

test('nothing is written when the new read leaves nothing to do, or the doc is gone', async () => {
  const done = { notifications: planNotifications({}) };
  assert.equal(await migrateDoc(fakeSnapshot({}, done), fakeStore(stale())), undefined);
  assert.equal(await migrateDoc(fakeSnapshot({}), fakeStore(stale())), undefined);
});

test('the retry is bounded', async () => {
  const store = fakeStore(...Array.from({ length: MAX_ATTEMPTS }, stale));
  await assert.rejects(migrateDoc(fakeSnapshot({}, ...Array.from({ length: MAX_ATTEMPTS }, () => ({}))), store), { code: 9 });
  assert.equal(store.log.filter(([step]) => step === 'write').length, MAX_ATTEMPTS);
});

test('another error is not retried', async () => {
  const store = fakeStore(Object.assign(new Error('denied'), { code: 7 }));
  await assert.rejects(migrateDoc(fakeSnapshot({}), store), { code: 7 });
  assert.equal(store.log.length, 2);
});

test('a failure is counted by its numeric code, else by its name, never by its message', () => {
  assert.equal(errorKey(Object.assign(new Error('users/abc denied'), { code: 7 })), 'code 7');
  assert.equal(errorKey(Object.assign(new TypeError('a@b.ch'), { code: 'a@b.ch' })), 'TypeError');
  assert.equal(errorKey(Object.assign(new Error('/Users/x/backup.json'), { code: 'ENOSPC' })), 'code ENOSPC');
  assert.equal(errorKey('a@b.ch'), 'unknown');
  assert.equal(errorKey(undefined), 'unknown');
});
