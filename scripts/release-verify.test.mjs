// Run: node --test scripts/release-verify.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyLive } from './release-shared.mjs';

// A site whose replies change over a fake clock; nothing really waits.
function site(reply) {
  let t = 0;
  const urls = [];
  return {
    urls,
    elapsed: () => t,
    opts: {
      now: () => t,
      sleep: async (ms) => { t += ms; },
      fetchText: async (url) => { urls.push(url); return reply(url, t); },
    },
  };
}
const serves = (version, main) => (url) => (url.includes('index.html') ? `<script src="${main}">` : `v="${version}"`);

test('new version at once: one attempt, no waiting', async () => {
  const s = site(serves('2.0.0', 'main-NEW.js'));
  await verifyLive('x', '2.0.0', s.opts);
  assert.equal(s.urls.length, 2);
  assert.equal(s.elapsed(), 0);
});

test('old version first, then the new one: passes, with a new address per attempt', async () => {
  const s = site((url, t) => (t < 20_000 ? serves('1.0.0', 'main-OLD.js') : serves('2.0.0', 'main-NEW.js'))(url));
  await verifyLive('x', '2.0.0', s.opts);
  assert.equal(s.elapsed(), 20_000);
  const index = s.urls.filter((u) => u.includes('index.html'));
  assert.equal(new Set(index).size, index.length);
});

test('a request that fails for a moment is checked again', async () => {
  const s = site((url, t) => { if (t < 5_000) throw new Error('HTTP 503'); return serves('2.0.0', 'main-NEW.js')(url); });
  await verifyLive('x', '2.0.0', s.opts);
  assert.equal(s.elapsed(), 5_000);
});

test('a build that stays old still fails, within two minutes', async () => {
  const s = site(serves('1.0.0', 'main-OLD.js'));
  await assert.rejects(verifyLive('x', '2.0.0', s.opts), /main-OLD\.js does NOT contain "2\.0\.0".*stale build/);
  assert.ok(s.elapsed() > 100_000 && s.elapsed() <= 120_000, `${s.elapsed()}`);
});
