import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseArgs, planConfig, planSection, versionTexts } from './set-privacy-version.logic.mjs';

const { line, policyVersion } = versionTexts('2.1.0', '2026-12-24');
const doc = (html) => ({ properties: { blocks: [{ id: 'a', type: 'text', html }] } });

test('texts: Swiss date in the line, YYYY-MM for the config', () => {
  assert.equal(line, 'Stand dieser Version: 2.1.0 / 24.12.2026.');
  assert.equal(policyVersion, '2026-12');
});

test('section: replaces only the version line; a second run skips', () => {
  const p = planSection(doc('<h1>18.</h1><p>Text.</p><p>Stand dieser Version: 2.0.0 / 26.10.2026.</p>'), line);
  assert.equal(p.action, 'update');
  assert.equal(p.blocks[0].html, `<h1>18.</h1><p>Text.</p><p>${line}</p>`);
  assert.equal(planSection({ properties: { blocks: p.blocks } }, line).action, 'skip');
});

test('section: missing, archived or without the line is only reported', () => {
  assert.equal(planSection(undefined, line).action, 'warn');
  assert.equal(planSection({ isArchived: true }, line).action, 'warn');
  assert.equal(planSection(doc('<p>x</p>'), line).action, 'warn');
});

test('config: updates an old version, leaves an empty one empty', () => {
  assert.equal(planConfig({ privacyPolicyVersion: '2026-03' }, policyVersion).action, 'update');
  assert.equal(planConfig({ privacyPolicyVersion: '2026-12' }, policyVersion).action, 'skip');
  assert.equal(planConfig({}, policyVersion).action, 'skip');
});

test('args', () => {
  assert.deepEqual(parseArgs(['2.1.0', '2026-12-24']), { version: '2.1.0', date: '2026-12-24', apply: false, askMembers: false });
  assert.equal(parseArgs(['2.1.0', '2026-12-24', '--apply', '--ask-members']).askMembers, true);
  for (const bad of [[], ['2.1'], ['2.1.0', '24.12.2026'], ['2.1.0', '2026-02-30'], ['2.1.0', '2026-12-24', '--x']]) assert.ok(parseArgs(bad).error);
});
