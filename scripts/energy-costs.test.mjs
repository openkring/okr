import { test } from 'node:test';
import assert from 'node:assert/strict';

import { COST_HEADER, MENU, PAGE_ID, PRICE_HEADER, SECTION_IDS, classify6400, formatNumber, ledgerByYear, litresOf, mergeYears, parseAdd, parseNumber, planMenu, readTables, sectionDocs } from './energy-costs.logic.mjs';

const chf = n => ({ amount: Math.round(n * 100), currency: 'CHF', periodicity: 'one-time' });
const dr = (bookingKey, accountKey, n) => ({ bookingKey, accountKey, debitAmount: chf(n), creditAmount: null });
const cr = (bookingKey, accountKey, n) => ({ bookingKey, accountKey, debitAmount: null, creditAmount: chf(n) });

test('classify6400: gas by keyword or supplier, Heizöl before gas, the rest is the utility', () => {
  assert.equal(classify6400('Erdgas 20.12.22-22.3.23', 'Energie 360 Grad AG'), 'gas');
  assert.equal(classify6400('Heizung / Warmwasser', ''), 'gas');
  assert.equal(classify6400('Erwartete Gasrechnung Q4 von Gemeindewerken', ''), 'gas');
  assert.equal(classify6400('Auflösung TP Gas Q4 GWS', ''), 'gas');
  assert.equal(classify6400('Heizöl 2000 l', 'Migrol'), 'oel');
  assert.equal(classify6400('Strom / Wasser / Abwasser Q1 2024', 'Gemeindewerke Stäfa'), 'utility');
  assert.equal(classify6400('Auflösung TP (Energie/Abwasser)', ''), 'utility');
});

test('litresOf: sums every litre figure, ignores a title with Vignette', () => {
  assert.equal(litresOf('(Lieferantenrechnung erstellt) Bleifrei 53l'), 53);
  assert.equal(litresOf('Bleifrei 50l, Diesel 30l'), 80);
  assert.equal(litresOf('Diesel 36.19 l, Bleifrei 27.36l'), 63.55);
  assert.equal(litresOf('Socar 79,08 l Bleifrei'), 79.08);
  assert.equal(litresOf('Socar Bleifrei 54l, Vignette'), 0);
  assert.equal(litresOf('Socar Treibstoff'), 0);
});

test('ledgerByYear: posted only, accruals net by booking year, fuel price from the titled bookings', () => {
  const bookings = new Map([
    ['g1', { status: 'posted', date: '20231231', title: 'Erwartete Gaskosten 10-12/2023' }],
    ['g2', { status: 'posted', date: '20240101', title: 'Auflösung TP Gaskosten 10-12/2023' }],
    ['g3', { status: 'posted', date: '20240104', title: 'Erdgas (30% Bio) 10-12/2023', counterparty: { name2: 'Energie 360 Grad AG' } }],
    ['u1', { status: 'posted', date: '20240410', title: 'Strom / Wasser Q1', counterparty: { name2: 'Gemeindewerke Stäfa' } }],
    ['x1', { status: 'cancelled', date: '20240410', title: 'Erdgas' }],
    ['f1', { status: 'posted', date: '20240531', title: 'Bleifrei 55 l' }],
    ['f2', { status: 'posted', date: '20240630', title: 'Socar' }],
  ]);
  const lines = [dr('g1', 'a64', 537.95), cr('g2', 'a64', 537.95), dr('g3', 'a64', 537.95), dr('u1', 'a64', 744.7), dr('x1', 'a64', 99), dr('f1', 'a6410', 110), dr('f2', 'a6410', 40), dr('missing', 'a64', 5)];
  const out = ledgerByYear(lines, bookings, { account6400: 'a64', account6410: 'a6410' });
  assert.deepEqual(out[2023], { gas: 537.95, oel: 0, treibstoff: 0, litres: 0, litreCost: 0 });
  assert.deepEqual(out[2024], { gas: 0, oel: 0, treibstoff: 150, litres: 55, litreCost: 110 });
});

test('formatNumber / parseNumber round-trip, the dash is null', () => {
  for (const [n, d] of [
    [1234.5, 2],
    [6000, 0],
    [0.07, 2],
    [12345678.9, 1],
  ])
    assert.equal(parseNumber(formatNumber(n, d)), Number(n.toFixed(d)));
  assert.equal(formatNumber(null, 2), '–');
  assert.equal(parseNumber('–'), null);
  assert.equal(parseNumber(''), null);
});

test('parseAdd: named numbers, year required, unknown fields refused', () => {
  assert.deepEqual(parseAdd('year=2024,stromKwh=6000,stromChf=2100.5'), { year: 2024, stromKwh: 6000, stromChf: 2100.5 });
  assert.throws(() => parseAdd('stromKwh=1'), /year/);
  assert.throws(() => parseAdd('year=2024,strom=1'), /unknown field/);
  assert.throws(() => parseAdd('year=2024,stromKwh=abc'), /not a number/);
});

test('mergeYears + tables: invoice figures survive a re-run, ledger is recomputed, prices derived, open year left out', () => {
  const ledger = { 2024: { gas: 2500, oel: 0, treibstoff: 900, litres: 400, litreCost: 720 }, 2026: { gas: 100, oel: 0, treibstoff: 0, litres: 0, litreCost: 0 } };
  const adds = [{ year: 2024, stromKwh: 6000, stromChf: 2100.5, wasserM3: 200, wasserChf: 1000.25, gasKwh: 18000, gasRp: 15.5 }];
  const first = mergeYears({ stored: new Map(), ledger, adds, lastYear: 2025 });
  assert.deepEqual(
    first.map(r => r.year),
    [2024]
  );
  const r = first[0];
  assert.equal(r.price.strom, 35.01);
  assert.equal(r.price.wasser, 5);
  assert.equal(r.price.gas, 15.5);
  assert.equal(r.price.treibstoff, 1.8);
  assert.equal(r.cost.oel, null);

  // write the tables, read them back, re-run with a changed ledger and no adds
  const docs = sectionDocs('scs', first, 2025);
  const ids = SECTION_IDS('scs');
  assert.deepEqual(docs[ids.costTable].properties.data.header, COST_HEADER);
  assert.deepEqual(docs[ids.priceTable].properties.data.header, PRICE_HEADER);
  const stored = readTables(docs[ids.costTable], docs[ids.priceTable]);
  const second = mergeYears({ stored, ledger: { 2024: { ...ledger[2024], gas: 2800 } }, adds: [], lastYear: 2025 });
  assert.equal(second[0].cost.strom, 2100.5);
  assert.equal(second[0].qty.wasser, 200);
  assert.equal(second[0].cost.gas, 2800);
  assert.equal(second[0].price.gas, 15.5); // the invoice price stays; it is not re-derived from the ledger
});

test('sectionDocs: treasurer only, published, charts leave out a type without figures', () => {
  const recs = mergeYears({ stored: new Map(), ledger: { 2025: { gas: 10, oel: 0, treibstoff: 5, litres: 2, litreCost: 5 } }, adds: [], lastYear: 2025 });
  const docs = sectionDocs('scs', recs, 2025);
  for (const d of Object.values(docs)) {
    assert.equal(d.roleNeeded, 'treasurer');
    assert.deepEqual(d.tenants, ['scs']);
  }
  const chart = docs[SECTION_IDS('scs').costChart].properties;
  assert.deepEqual(
    chart.series.map(s => s.name),
    ['Gas', 'Treibstoff']
  );
});

test('planMenu: forks a shared parent, inserts the sub after Berichte, creates sub and row', () => {
  const shared = { id: 'accounting-menu', name: 'accounting-menu', tenants: ['bka', 'scs'], menuItems: ['accounting-overview', 'accounting-reports', 'accounting-closing'] };
  const plan = planMenu('scs', [shared]);
  const fork = plan.find(p => p.id === 'accounting-menu_scs').create;
  assert.deepEqual(fork.menuItems, ['accounting-overview', 'accounting-reports', MENU.sub, 'accounting-closing']);
  assert.equal(fork.forkedFrom, 'accounting-menu');
  assert.deepEqual(fork.tenants, ['scs']);
  assert.deepEqual(plan.find(p => p.id === 'accounting-menu').set, { tenants: ['bka'] });
  const row = plan.find(p => p.id === `${MENU.row}_scs`).create;
  assert.equal(row.url, `/private/${PAGE_ID('scs')}/c-contentpage`);
  assert.equal(row.roleNeeded, 'treasurer');
});

test('planMenu: an own copy is updated in place; a second run plans nothing', () => {
  const own = { id: 'accounting-menu_bkg', name: 'accounting-menu', tenants: ['bkg'], forkedFrom: 'accounting-menu', menuItems: ['accounting-reports'] };
  const plan = planMenu('bkg', [own]);
  assert.deepEqual(plan[0].set, { menuItems: ['accounting-reports', MENU.sub] });
  const done = [{ ...own, menuItems: plan[0].set.menuItems }, ...plan.filter(p => p.create).map(p => ({ id: p.id, ...p.create }))];
  assert.deepEqual(
    planMenu('bkg', done).filter(p => p.create || p.set),
    []
  );
});
