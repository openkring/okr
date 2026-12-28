import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { NEW_OPERATOR, OPERATORS, missingOperators, parseChapters, planOperator, planPage, planSection, toHtml } from './publish-privacy-3-0-0.logic.mjs';

const chapters = parseChapters(readFileSync(new URL('./privacy-3-0-0/text.md', import.meta.url), 'utf8'), '28.12.2026');

test('html: headings, lists, marks, links and escaping', () => {
  assert.equal(toHtml('## 1. A & B\n\nText *x*.\n\n- **k:** v\n- [l](https://a.ch/b)\n### W'),
    '<h1>1. A &amp; B</h1><p>Text <em>x</em>.</p><ul><li><p><strong>k:</strong> v</p></li>'
    + '<li><p><a href="https://a.ch/b" target="_blank">l</a></p></li></ul><h2>W</h2>');
});

test('text: 21 sections, chapters 1–20 in order, no markdown or open placeholder left', () => {
  assert.equal(chapters.size, 21);
  const numbers = [...chapters.values()].map((h) => h.match(/^<h1>(\d+)\. /)?.[1]).filter(Boolean).map(Number);
  assert.deepEqual(numbers, Array.from({ length: 20 }, (_, i) => i + 1));
  for (const [key, html] of chapters) {
    const text = html.replace(/<[^>]+>/g, '');
    assert.doesNotMatch(text, /\*|\]\(|\[|@(?!APPNAME@|DOMAIN@)[A-Z]+@|^#/, key);
  }
  assert.match(chapters.get('privacy18changes'), /<p>Stand dieser Version: 3\.0\.0 \/ 28\.12\.2026\.<\/p>$/);
});

test('text: the additions are in and what they replace is gone', () => {
  const c12 = chapters.get('privacy12dataProcessing');
  for (const s of ['Google Cloud Translation', 'Capawesome', 'Google Gemini', 'Limited Use', 'Kalender synchronisieren']) assert.ok(c12.includes(s), s);
  assert.ok(!c12.includes('Flugdaten, Übersetzung'));
  assert.ok(chapters.get('privacy10maps').includes('Tracker'));
  assert.ok(!chapters.get('privacy10maps').includes('Er wird nicht gespeichert'));
  assert.ok(![...chapters.values()].join('').includes('Cookie-Einstellungen'));
});

test('section: update, table to article, skip on the second run, refuse anything unexpected', () => {
  const article = { type: 'article', index: 'n:a t:article', properties: { blocks: [{ id: 'classic-text', type: 'text', html: 'x' }] } };
  const p = planSection(article, '<p>y</p>');
  assert.equal(p.action, 'update');
  assert.equal(planSection({ ...article, ...p.patch }, '<p>y</p>').action, 'skip');
  const t = planSection({ type: 'table', index: 'n:a t:table tt:', properties: { data: {} } }, '<p>y</p>');
  assert.equal(t.patch.type, 'article');
  assert.equal(t.patch.index, 'n:a t:article tt:');
  assert.equal(planSection(undefined, 'y').action, 'error');
  assert.equal(planSection({ ...article, properties: { blocks: [{}, {}] } }, 'y').action, 'error');
});

test('operator: one section per tenant, visible only there', () => {
  const p = planOperator(undefined, { type: 'article', state: 'published', roleNeeded: 'public', tenants: ['system'] }, 'scs', OPERATORS.scs);
  assert.equal(p.action, 'create');
  assert.deepEqual(p.patch.tenants, ['scs']);
  assert.equal(p.patch.name, 'scs_privacy_operator');
  assert.equal(p.patch.state, 'published');
  assert.equal(planOperator(p.patch, {}, 'scs', OPERATORS.scs).action, 'skip');
});

test('page: swaps the operator once; a tenant without operator is reported', () => {
  const p = planPage({ sections: ['privacy03operator', 'privacy_operator', 'privacy04dpo'] });
  assert.deepEqual(p.patch.sections, ['privacy03operator', NEW_OPERATOR, 'privacy04dpo']);
  assert.equal(planPage(p.patch).action, 'skip');
  assert.equal(planPage({ sections: [] }).action, 'error');
  assert.deepEqual(missingOperators({ tenants: ['system', 'scs', 'neu'] }), ['neu']);
});
