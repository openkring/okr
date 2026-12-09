/**
 * Pure logic of `energy-costs.mjs` — the «Energiekosten» statistics page (Buchhaltung › Statistiken).
 *
 * The page is an ordinary CMS content page with four sections: a chart and a table of the yearly energy
 * cost per type, and a chart and a table of the yearly price per type. The two TABLE sections are the
 * store: every run reads them back, so the figures taken from invoices by hand (Strom and Wasser of the
 * utility's year-end invoice, gas consumption) survive the next run and need no file in the repo.
 *
 * Per type and year:
 *   - Strom, Wasser: cost, consumption and price come from the utility's year-end invoice (page 2,
 *     «Abrechnung 01.01.–31.12.»); never from the Akonto bookings. Strom = Energie + Netznutzung + Abgaben,
 *     Wasser = Wasser + Abwasser, all inkl. MwSt. Given once per year with `--add`.
 *   - Gas: cost = the posted lines on account 6400 whose booking is a gas booking, by booking year (the
 *     year-end accruals put each quarter into its year); consumption and price from the gas invoices.
 *   - Heizöl: cost = posted lines on 6400 whose booking names Heizöl / Öl (none so far).
 *   - Treibstoff: cost = all posted lines on 6410; litres parsed from the booking title («Bleifrei 53 l»),
 *     price = cost of the titled bookings / their litres (a title with «Vignette» is left out of the price).
 * Only completed fiscal years are shown (calendar years; < current year).
 */

export const PAGE_ID = tid => `accounting-energy-costs_${tid}`;
export const SECTION_IDS = tid => ({
  costChart: `energy-costs-chart_${tid}`,
  costTable: `energy-costs-table_${tid}`,
  priceChart: `energy-prices-chart_${tid}`,
  priceTable: `energy-prices-table_${tid}`,
});
export const MENU = {
  parent: 'accounting-menu',
  after: 'accounting-reports',
  sub: 'accounting-statistics',
  row: 'accounting-energy-costs',
};

export const TYPES = ['strom', 'gas', 'wasser', 'oel', 'treibstoff'];
export const TYPE_LABEL = { strom: 'Strom', gas: 'Gas', wasser: 'Wasser/Abwasser', oel: 'Heizöl', treibstoff: 'Treibstoff' };
const TYPE_COLOR = { strom: '#f2b705', gas: '#3880ff', wasser: '#2dd36f', oel: '#92400e', treibstoff: '#eb445a' };

/** the price unit per type, as it is printed in the table header and the chart legend */
export const PRICE_UNIT = { strom: 'Rp./kWh', gas: 'Rp./kWh', wasser: 'Fr./m³', oel: 'Fr./100 l', treibstoff: 'Fr./l' };
export const QTY_UNIT = { strom: 'kWh', gas: 'kWh', wasser: 'm³', oel: 'l', treibstoff: 'l' };

// ── classification of a 6400 booking ────────────────────────────────────────────────────────────

const GAS = /\b(erd)?gas|energie ?360|heizung|warmwasser/i;
const OEL = /heiz(ö|oe)l|(^|[\s,(/])(ö|oe)l\b/i;

/** 'gas' | 'oel' | 'utility' (Strom/Wasser of the municipal utility, taken from its invoice instead) */
export function classify6400(title = '', counterparty = '') {
  const text = `${title} ${counterparty}`;
  if (OEL.test(text)) return 'oel';
  if (GAS.test(text)) return 'gas';
  return 'utility';
}

/** litres in a fuel booking title: «Bleifrei 51.84 l», «26.56 l Bleifrei», «Bleifrei 50l, Diesel 30l» (summed); 0 = none */
export function litresOf(title = '') {
  if (/vignette/i.test(title)) return 0;
  let sum = 0;
  for (const m of title.matchAll(/(\d+(?:[.,]\d+)?)\s*l\b/gi)) sum += Number(m[1].replace(',', '.'));
  return Math.round(sum * 100) / 100;
}

const lineAmount = l => (l.debitAmount?.amount ?? 0) - (l.creditAmount?.amount ?? 0);

/**
 * Ledger part per year: { [year]: { gas, oel, treibstoff, litres, litreCost } } in CHF (minor units / 100).
 * `lines` are the booking lines of 6400 (`account6400`) and 6410 (`account6410`); `bookings` by okey.
 * Only `posted` bookings count; a line without its booking is skipped.
 */
export function ledgerByYear(lines, bookingsByKey, { account6400, account6410 }) {
  const out = {};
  const year = y => (out[y] ??= { gas: 0, oel: 0, treibstoff: 0, litres: 0, litreCost: 0 });
  for (const l of lines) {
    const b = bookingsByKey.get(l.bookingKey);
    if (!b || b.status !== 'posted' || !/^\d{8}$/.test(b.date ?? '')) continue;
    const y = Number(b.date.slice(0, 4));
    const amount = lineAmount(l);
    if (l.accountKey === account6410) {
      year(y).treibstoff += amount;
      const litres = litresOf(b.title);
      if (litres > 0 && amount > 0) {
        year(y).litres += litres;
        year(y).litreCost += amount;
      }
    } else if (l.accountKey === account6400) {
      const kind = classify6400(b.title, counterpartyName(b.counterparty));
      if (kind !== 'utility') year(y)[kind] += amount;
    }
  }
  for (const v of Object.values(out)) for (const k of ['gas', 'oel', 'treibstoff', 'litreCost']) v[k] = v[k] / 100;
  return out;
}

const counterpartyName = c => [c?.name1, c?.name2, c?.label].filter(Boolean).join(' ');

// ── number formatting (de-CH) and parsing back from the table ───────────────────────────────────

const fmt = digits => new Intl.NumberFormat('de-CH', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const DASH = '–';
export function formatNumber(value, digits) {
  return value === null || value === undefined || !Number.isFinite(value) ? DASH : fmt(digits).format(value);
}
/** inverse of formatNumber; null for the dash or an empty cell */
export function parseNumber(cell) {
  const text = String(cell ?? '')
    .replace(/<[^>]*>/g, '')
    .replace(/[’'\s]/g, '')
    .trim();
  if (!text || text === DASH) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

// ── the year records ────────────────────────────────────────────────────────────────────────────

/**
 * A year record: { year, cost: {type: CHF|null}, qty: {type: number|null}, price: {type: number|null} }.
 * Price units: PRICE_UNIT. Strom/Gas prices in Rappen per kWh.
 */
export function emptyYear(year) {
  const nulls = () => Object.fromEntries(TYPES.map(t => [t, null]));
  return { year, cost: nulls(), qty: nulls(), price: nulls() };
}

export const COST_HEADER = ['Jahr', ...TYPES.map(t => `${TYPE_LABEL[t]} (Fr.)`), 'Total (Fr.)'];
/** the price table also keeps the consumption: Menge and Preis per type */
export const PRICE_TYPES = ['strom', 'gas', 'wasser', 'oel', 'treibstoff'];
export const PRICE_HEADER = ['Jahr', ...PRICE_TYPES.flatMap(t => [`${TYPE_LABEL[t]} (${QTY_UNIT[t]})`, `${TYPE_LABEL[t]} (${PRICE_UNIT[t]})`])];
const QTY_DIGITS = { strom: 0, gas: 0, wasser: 0, oel: 0, treibstoff: 1 };
const PRICE_DIGITS = { strom: 2, gas: 2, wasser: 2, oel: 2, treibstoff: 2 };

/** reads the year records back from the stored cost and price tables (either may be missing) */
export function readTables(costTable, priceTable) {
  const years = new Map();
  const get = y => {
    if (!years.has(y)) years.set(y, emptyYear(y));
    return years.get(y);
  };
  for (const row of rowsOf(costTable, COST_HEADER.length)) {
    const y = Number(row[0]);
    if (!Number.isInteger(y)) continue;
    TYPES.forEach((t, i) => {
      get(y).cost[t] = parseNumber(row[i + 1]);
    });
  }
  for (const row of rowsOf(priceTable, PRICE_HEADER.length)) {
    const y = Number(row[0]);
    if (!Number.isInteger(y)) continue;
    PRICE_TYPES.forEach((t, i) => {
      get(y).qty[t] = parseNumber(row[1 + 2 * i]);
      get(y).price[t] = parseNumber(row[2 + 2 * i]);
    });
  }
  return years;
}

function rowsOf(table, width) {
  const body = table?.properties?.data?.body ?? [];
  const header = table?.properties?.data?.header ?? [];
  if (header.length !== width) return []; // a table edited into another shape is not read back (reported by the caller)
  const rows = [];
  for (let i = 0; i + width <= body.length; i += width) rows.push(body.slice(i, i + width));
  return rows;
}

/**
 * Merges the stored records, the ledger and the `--add` entries into the records of the completed years.
 * - ledger wins for gas/oel/treibstoff cost and the fuel litres/price (it is recomputed every run);
 * - an `--add` entry wins over the stored invoice figures of its year;
 * - a gas price without its own figure is cost / kWh.
 * Years: from the first year with any figure up to `lastYear` (the last completed year).
 */
export function mergeYears({ stored, ledger, adds, lastYear }) {
  const years = new Map([...stored].map(([y, r]) => [y, structuredClone(r)]));
  const get = y => {
    if (!years.has(y)) years.set(y, emptyYear(y));
    return years.get(y);
  };
  for (const [ys, l] of Object.entries(ledger)) {
    const r = get(Number(ys));
    r.cost.gas = round2(l.gas) || null;
    r.cost.oel = round2(l.oel) || null;
    r.cost.treibstoff = round2(l.treibstoff) || null;
    r.qty.treibstoff = l.litres > 0 ? round1(l.litres) : null;
    r.price.treibstoff = l.litres > 0 ? round2(l.litreCost / l.litres) : null;
  }
  for (const a of adds) {
    const r = get(a.year);
    if (a.stromChf !== undefined) r.cost.strom = a.stromChf;
    if (a.stromKwh !== undefined) r.qty.strom = a.stromKwh;
    if (a.wasserChf !== undefined) r.cost.wasser = a.wasserChf;
    if (a.wasserM3 !== undefined) r.qty.wasser = a.wasserM3;
    if (a.gasKwh !== undefined) r.qty.gas = a.gasKwh;
    if (a.gasRp !== undefined) r.price.gas = a.gasRp;
    if (a.oelL !== undefined) r.qty.oel = a.oelL;
  }
  for (const r of years.values()) {
    if (r.cost.strom && r.qty.strom) r.price.strom = round2((r.cost.strom * 100) / r.qty.strom);
    if (r.cost.wasser && r.qty.wasser) r.price.wasser = round2(r.cost.wasser / r.qty.wasser);
    if (r.price.gas === null && r.cost.gas && r.qty.gas) r.price.gas = round2((r.cost.gas * 100) / r.qty.gas);
    if (r.cost.oel && r.qty.oel) r.price.oel = round2((r.cost.oel * 100) / r.qty.oel);
  }
  const all = [...years.values()].filter(r => r.year <= lastYear && hasAny(r)).sort((a, b) => a.year - b.year);
  return all;
}

const hasAny = r => TYPES.some(t => r.cost[t] !== null || r.qty[t] !== null);
const round2 = n => Math.round(n * 100) / 100;
const round1 = n => Math.round(n * 10) / 10;

/** parses `--add year=2026,stromKwh=6000,stromChf=2100,wasserM3=200,wasserChf=1000,gasKwh=12000,gasRp=15.5` */
export function parseAdd(text) {
  const out = {};
  const allowed = ['year', 'stromKwh', 'stromChf', 'wasserM3', 'wasserChf', 'gasKwh', 'gasRp', 'oelL'];
  for (const part of text.split(',')) {
    const [k, v] = part.split('=').map(s => s.trim());
    if (!allowed.includes(k)) throw new Error(`--add: unknown field «${k}» (allowed: ${allowed.join(', ')})`);
    const n = Number(v);
    if (!Number.isFinite(n)) throw new Error(`--add: ${k}=${v} is not a number`);
    out[k] = n;
  }
  if (!Number.isInteger(out.year)) throw new Error('--add needs year=YYYY');
  return out;
}

// ── the section properties ──────────────────────────────────────────────────────────────────────

/** the types that have any figure in the given field; Heizöl stays out of a chart while it has none */
const typesWith = (records, field) => TYPES.filter(t => records.some(r => r[field][t] !== null));

export function costTableProps(records) {
  const body = records.flatMap(r => {
    const total = TYPES.reduce((s, t) => s + (r.cost[t] ?? 0), 0);
    return [String(r.year), ...TYPES.map(t => formatNumber(r.cost[t], 2)), formatNumber(round2(total), 2)];
  });
  return tableProps(COST_HEADER, body, ['narrow', ...TYPES.map(() => 'auto'), 'auto']);
}

export function priceTableProps(records) {
  const body = records.flatMap(r => [String(r.year), ...PRICE_TYPES.flatMap(t => [formatNumber(r.qty[t], QTY_DIGITS[t]), formatNumber(r.price[t], PRICE_DIGITS[t])])]);
  return tableProps(PRICE_HEADER, body, ['narrow', ...PRICE_TYPES.flatMap(() => ['auto', 'auto'])]);
}

function tableProps(header, body, widths) {
  return {
    data: { header, body },
    grid: { template: widths.map(w => (w === 'narrow' ? '70px' : 'auto')).join(' '), gap: '1px', backgroundColor: '', padding: '1px', showTitleAs: 'none' },
    header: { backgroundColor: 'var(--ion-color-light)', textAlign: 'right', fontSize: '0.9rem', fontWeight: 'bold', padding: '5px', textColor: '', border: '' },
    body: { backgroundColor: '', textAlign: 'right', fontSize: '0.9rem', fontWeight: 'normal', padding: '5px', textColor: '', border: '0.5px solid var(--ion-color-light-shade)' },
    columns: widths.map((w, i) => ({ width: w, align: i === 0 ? 'left' : 'right' })),
    responsive: { mode: 'scroll', breakpoint: 'tablet' },
  };
}

const tooltip = { trigger: 'axis' };
const legend = { top: 0, type: 'scroll' };
const grid = { left: 56, right: 56, top: 48, bottom: 32 };

/** stacked bars: the yearly cost per type (CHF) */
export function costChartProps(records) {
  const types = typesWith(records, 'cost');
  return {
    tooltip,
    legend,
    grid,
    xAxis: { type: 'category', data: records.map(r => String(r.year)) },
    yAxis: { type: 'value', name: 'Fr.' },
    series: types.map(t => ({
      name: TYPE_LABEL[t],
      type: 'bar',
      stack: 'cost',
      color: TYPE_COLOR[t],
      emphasis: { focus: 'series' },
      data: records.map(r => r.cost[t]),
    })),
  };
}

/**
 * Lines: the yearly price per type. Strom and Gas in Rp./kWh on the left axis, Wasser and Treibstoff
 * (Fr. per m³ / per litre) on the right one — the units differ, one axis would flatten them.
 */
export function priceChartProps(records) {
  const types = typesWith(records, 'price');
  const right = t => t === 'wasser' || t === 'treibstoff' || t === 'oel';
  return {
    tooltip,
    legend,
    grid,
    xAxis: { type: 'category', data: records.map(r => String(r.year)) },
    yAxis: [
      { type: 'value', name: 'Rp./kWh' },
      { type: 'value', name: 'Fr.' },
    ],
    series: types.map(t => ({
      name: `${TYPE_LABEL[t]} (${PRICE_UNIT[t]})`,
      type: 'line',
      color: TYPE_COLOR[t],
      connectNulls: true,
      yAxisIndex: right(t) ? 1 : 0,
      data: records.map(r => r.price[t]),
    })),
  };
}

// ── the documents ───────────────────────────────────────────────────────────────────────────────

const NOTE = 'Erzeugt von scripts/energy-costs.mjs — die beiden Tabellen sind der Datenspeicher, ein Lauf liest sie zurück und schreibt alle vier Abschnitte neu.';

export function sectionDoc({ id, tid, type, name, title, intro, properties }) {
  return {
    type,
    name,
    title,
    subTitle: '',
    intro,
    introPosition: 'above',
    index: `n:${name} t:${type}`,
    state: 'published',
    color: 0,
    colSize: '12',
    roleNeeded: 'treasurer',
    isArchived: false,
    content: { htmlContent: '<p></p>', colSize: 4, position: 0 },
    notes: NOTE,
    tags: '',
    tenants: [tid],
    properties,
  };
}

export function sectionDocs(tid, records, lastYear) {
  const ids = SECTION_IDS(tid);
  const first = records[0]?.year ?? lastYear;
  const span = `${first}–${lastYear}`;
  return {
    [ids.costChart]: sectionDoc({
      id: ids.costChart,
      tid,
      type: 'chart',
      name: ids.costChart,
      title: `Energiekosten pro Jahr ${span}`,
      intro: 'Strom und Wasser aus der Jahresabrechnung der Gemeindewerke, Gas und Heizöl aus den Buchungen auf Konto 6400, Treibstoff aus Konto 6410.',
      properties: costChartProps(records),
    }),
    [ids.costTable]: sectionDoc({ id: ids.costTable, tid, type: 'table', name: ids.costTable, title: 'Kosten pro Energieart', intro: 'Beträge in Franken inkl. MwSt. Wasser umfasst Wasser und Abwasser.', properties: costTableProps(records) }),
    [ids.priceChart]: sectionDoc({ id: ids.priceChart, tid, type: 'chart', name: ids.priceChart, title: `Energiepreise pro Jahr ${span}`, intro: 'Durchschnittspreis inkl. MwSt und aller Gebühren, berechnet aus Kosten und Verbrauch auf unseren Rechnungen.', properties: priceChartProps(records) }),
    [ids.priceTable]: sectionDoc({ id: ids.priceTable, tid, type: 'table', name: ids.priceTable, title: 'Verbrauch und Preise', intro: 'Strom und Gas in Rappen pro kWh, Wasser in Franken pro m³, Treibstoff in Franken pro Liter.', properties: priceTableProps(records) }),
  };
}

export function pageDoc(tid) {
  const ids = SECTION_IDS(tid);
  return {
    name: 'Energiekosten',
    index: 'n:Energiekosten',
    tags: '',
    title: 'Energiekosten',
    subTitle: '',
    abstract: '',
    logoUrl: '',
    logoAltText: '',
    bannerUrl: '',
    bannerAltText: '',
    meta: [],
    type: 'content',
    state: 'published',
    notes: NOTE,
    sections: [ids.costChart, ids.costTable, ids.priceChart, ids.priceTable],
    isPrivate: true,
    blogType: 'list',
    locationKey: '',
    tenants: [tid],
    isArchived: false,
  };
}

/**
 * The menu plan: the tenant's own copy of `accounting-menu` (fork on edit, like the menu editor does)
 * gets the `accounting-statistics` sub after `accounting-reports`; the sub holds the page row.
 * `menuDocs` are all docs named accounting-menu / accounting-statistics / accounting-energy-costs.
 * Returns a list of { id, create?, set?, expect?, reason }.
 */
export function planMenu(tid, menuDocs) {
  const plan = [];
  const parents = menuDocs.filter(d => d.name === MENU.parent && (d.tenants ?? []).includes(tid));
  if (parents.length !== 1) throw new Error(`${tid}: expected exactly one ${MENU.parent} doc, found ${parents.length}`);
  const parent = parents[0];
  const children = parent.menuItems ?? [];
  const withSub = children.includes(MENU.sub) ? children : children.includes(MENU.after) ? children.flatMap(c => (c === MENU.after ? [c, MENU.sub] : [c])) : [...children, MENU.sub];
  if (parent.forkedFrom || (parent.tenants ?? []).length === 1) {
    if (withSub !== children) plan.push({ id: parent.id, set: { menuItems: withSub }, expect: { menuItems: children }, reason: `add ${MENU.sub} to the tenant's own ${MENU.parent}` });
    else plan.push({ id: parent.id, reason: `${MENU.sub} already listed` });
  } else {
    const forkId = `${MENU.parent}_${tid}`;
    const { id: _id, ...rest } = parent;
    plan.push({ id: forkId, create: { ...rest, okey: forkId, tenants: [tid], forkedFrom: parent.id, menuItems: withSub }, reason: `fork ${MENU.parent} for ${tid} (a shared doc), with ${MENU.sub}` });
    plan.push({ id: parent.id, set: { tenants: parent.tenants.filter(t => t !== tid) }, expect: { tenants: parent.tenants }, reason: `${tid} leaves the shared ${MENU.parent} (it has its own copy now)` });
  }
  const base = { isArchived: false, tenants: [tid], roleNeeded: 'treasurer', description: '', tags: '', data: [], nickName: '' };
  if (!menuDocs.some(d => d.name === MENU.sub && (d.tenants ?? []).includes(tid))) {
    const id = `${MENU.sub}_${tid}`;
    plan.push({ id, create: { ...base, okey: id, name: MENU.sub, action: 'sub', url: '', icon: 'chart', label: `@item.${MENU.sub}`, menuItems: [MENU.row], index: `n:${MENU.sub} a:sub k:${id}` }, reason: 'the Statistiken sub' });
  }
  if (!menuDocs.some(d => d.name === MENU.row && (d.tenants ?? []).includes(tid))) {
    const id = `${MENU.row}_${tid}`;
    plan.push({ id, create: { ...base, okey: id, name: MENU.row, action: 'navigate', url: `/private/${PAGE_ID(tid)}/c-contentpage`, icon: 'flash', label: `@item.${MENU.row}`, menuItems: [], index: `n:${MENU.row} a:navigate k:${id}` }, reason: 'the Energiekosten row' });
  }
  return plan;
}
