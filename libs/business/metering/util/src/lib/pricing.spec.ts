import { describe, expect, it } from 'vitest';
import {
  ADD_ON_BLOCKS, ADD_ON_PRICES, BANDS, optionBlocks, MAX_TOPUP, MIN_TOPUP, PINGEN_LETTER_PRODUCTS, TRANSACTION_PRICES, addOnTotal, applyHysteresis,
  bandOf, commissionForTenant, priceOfBand, quoteTransaction, roundToFiveCentimes, transactionAmount, weightedUsers,
} from './pricing';
import type { BandId } from './pricing';

describe('the band table itself', () => {
  // The table is normative (pricing spec §4). A gap or an overlap would make bandOf() silently
  // return the wrong band for the users that fall in it, which is a billing error nobody sees.
  it('is contiguous, ascending and capped', () => {
    expect(BANDS[0].from).toBe(1);
    expect(BANDS[BANDS.length - 1].to).toBe(Infinity);
    BANDS.forEach((band, i) => {
      if (i === 0) return;
      expect(band.from).toBe(BANDS[i - 1].to + 1);      // no gap, no overlap
      expect(band.price).toBeGreaterThan(BANDS[i - 1].price);
    });
  });

  it('matches the published prices exactly', () => {
    expect(BANDS.map(b => b.price)).toEqual([9, 15, 25, 35, 49, 79, 119, 199]);
  });
});

describe('weightedUsers — privileged accounts count double (§3)', () => {
  it('adds the privileged count a second time', () => {
    // The spec's own worked example: 20 members, 6 privileged → 26 → KringXS, not KringXXS.
    expect(weightedUsers(20, 6)).toBe(26);
    expect(bandOf(weightedUsers(20, 6)).id).toBe('KringXS');
  });

  it('never goes negative on nonsense input', () => {
    expect(weightedUsers(-5, -1)).toBe(0);
  });
});

describe('bandOf — the boundaries §8 asks about', () => {
  const cases: [number, BandId][] = [
    [0, 'KringXXS'],       // no accounts is cheap, not free (§2: no free tier)
    [1, 'KringXXS'],
    [25, 'KringXXS'], [26, 'KringXS'],
    [50, 'KringXS'], [51, 'KringS'],
    [100, 'KringS'], [101, 'KringM'],
    [249, 'KringM'], [250, 'KringL'],
    [499, 'KringL'], [500, 'KringXL'],
    [999, 'KringXL'], [1000, 'KringXXL'],
    [1999, 'KringXXL'], [2000, 'KringXXXL'],
    [50_000, 'KringXXXL'],   // the cap is absolute
  ];
  it.each(cases)('n = %i → %s', (n, expected) => {
    expect(bandOf(n).id).toBe(expected);
  });
});

describe('add-ons (§7) — flat, band-independent', () => {
  it('sums the flat prices', () => {
    expect(addOnTotal(['buchhaltung', 'logbuch']).total).toBe(25);
  });

  it('counts a duplicated id once', () => {
    expect(addOnTotal(['logbuch', 'logbuch']).total).toBe(5);
  });

  it('reports an unknown id instead of failing the month', () => {
    // A partner on a newer openkring may report an add-on this deployment cannot price. Losing
    // the whole month's commission over one string would be worse than under-charging by one.
    const result = addOnTotal(['logbuch', 'zeitmaschine']);
    expect(result.total).toBe(5);
    expect(result.unknown).toEqual(['zeitmaschine']);
  });

  it('prices all ten published add-ons', () => {
    expect(Object.keys(ADD_ON_PRICES)).toHaveLength(10);
    expect(ADD_ON_PRICES['buchhaltung']).toBe(20);
    expect(ADD_ON_PRICES['crm']).toBe(10);
  });
});

describe('applyHysteresis (§9.1) — up now, down after two months', () => {
  it('has nothing to hold in the first month', () => {
    expect(applyHysteresis('KringM', [])).toBe('KringM');
  });

  it('moves up immediately', () => {
    expect(applyHysteresis('KringXXL', ['KringXL'])).toBe('KringXXL');
  });

  it('holds the higher band through a one-month dip — the §8 acceptance case', () => {
    expect(applyHysteresis('KringXL', ['KringXXL'])).toBe('KringXXL');
  });

  it('drops on the second consecutive month below', () => {
    // month 1 measured low but was billed XXL (held); month 2 measures low again → XL.
    expect(applyHysteresis('KringXL', ['KringXXL', 'KringXXL'])).toBe('KringXL');
  });

  it('does not drop when the dip was interrupted by a month back at the higher band', () => {
    // billed: XXL (held after a dip), then XXL genuinely earned → this dip starts over.
    expect(applyHysteresis('KringXL', ['KringXXL', 'KringXL'])).toBe('KringXXL');
  });

  it('a tenant that stays flat keeps its band', () => {
    expect(applyHysteresis('KringM', ['KringM', 'KringM'])).toBe('KringM');
  });
});

describe('commissionForTenant — the arithmetic the 10 % rests on', () => {
  // C3 §2's worked example, the reason per-tenant records are mandatory: the same 400 weighted
  // users are worth 2.4× more split across eight tenants than held in one.
  it('one tenant of 400 weighted users yields CHF 4.90', () => {
    const r = commissionForTenant({ totalUsers: 400, privilegedUsers: 0, addOns: [] });
    expect(r.band).toBe('KringL');
    expect(r.subtotal).toBe(49);
    expect(r.commission).toBe(4.9);
  });

  it('eight tenants of 50 yield CHF 12.00 together', () => {
    const each = commissionForTenant({ totalUsers: 50, privilegedUsers: 0, addOns: [] });
    expect(each.band).toBe('KringXS');
    expect(each.subtotal).toBe(15);
    expect(roundToFiveCentimes(each.commission * 8)).toBe(12);
  });

  it('the CHF 9 floor counts — there is no free tenant (§8.2)', () => {
    const r = commissionForTenant({ totalUsers: 1, privilegedUsers: 0, addOns: [] });
    expect(r.commission).toBe(0.9);
  });

  it('add-ons count toward the 10 %', () => {
    const r = commissionForTenant({
      totalUsers: 100, privilegedUsers: 0, addOns: ['buchhaltung', 'logbuch'],
    });
    expect(r.bandPrice).toBe(25);       // KringS
    expect(r.addOnTotal).toBe(25);
    expect(r.subtotal).toBe(50);
    expect(r.commission).toBe(5);
  });

  it('bills the held band, not the measured one, during a one-month dip', () => {
    const r = commissionForTenant({
      totalUsers: 990, privilegedUsers: 0, addOns: [], history: ['KringXXL'],
    });
    expect(r.weightedUsers).toBe(990);  // measured: KringXL
    expect(r.band).toBe('KringXXL');    // billed: held
    expect(r.bandPrice).toBe(119);
  });

  it('weights privileged users before choosing the band', () => {
    // 240 members + 30 privileged = 270 weighted → KringL, not KringM.
    const r = commissionForTenant({ totalUsers: 240, privilegedUsers: 30, addOns: [] });
    expect(r.weightedUsers).toBe(270);
    expect(r.band).toBe('KringL');
  });

  it('rounds to five centimes', () => {
    // KringM 35 + Lohnbuchhaltung 5 = 40 → 4.00; and an odd subtotal rounds, never truncates.
    expect(commissionForTenant({
      totalUsers: 150, privilegedUsers: 0, addOns: ['lohnbuchhaltung'],
    }).commission).toBe(4);
    expect(roundToFiveCentimes(2.43)).toBe(2.45);
    expect(roundToFiveCentimes(2.41)).toBe(2.4);
  });
});

describe('the formula is not the price (§5)', () => {
  it('the table wins where f(n) disagrees', () => {
    // f(1000) = 3.45 + 1.03·1000^0.62 ≈ 78, the table says 119. Anyone "fixing" the table to match
    // the formula would cut every commission in that band by a third.
    const f = (n: number) => 3.45 + 1.03 * Math.pow(n, 0.62);
    expect(Math.round(f(1000))).not.toBe(priceOfBand('KringXXL'));
    expect(priceOfBand('KringXXL')).toBe(119);
  });
});

describe('transaction price list — prepaid per-unit costs (Pingen letters)', () => {
  it('states the Pingen letter prices in Rappen: B2 1.20, B-Post 1.70, A-Post 2.00, CHF 0.30 for every page (owner 2026-12-11)', () => {
    expect(TRANSACTION_PRICES['pingen-letter-b2']).toEqual({ perUnit: 120, perPage: 30, includedPages: 0 });
    expect(TRANSACTION_PRICES['pingen-letter-b']).toEqual({ perUnit: 170, perPage: 30, includedPages: 0 });
    expect(TRANSACTION_PRICES['pingen-letter-a']).toEqual({ perUnit: 200, perPage: 30, includedPages: 0 });
  });

  it('prices one letter of one page at CHF 1.50 (B2), 2.00 (B-Post), 2.30 (A-Post)', () => {
    expect(quoteTransaction('pingen-letter-b2', 1, 1).total).toBe(150);
    expect(quoteTransaction('pingen-letter-b', 1, 1).total).toBe(200);
    expect(quoteTransaction('pingen-letter-a', 1, 1).total).toBe(230);
  });

  it('maps each Pingen delivery product to its own price', () => {
    expect(PINGEN_LETTER_PRODUCTS).toEqual({ bulk: 'pingen-letter-b2', cheap: 'pingen-letter-b', fast: 'pingen-letter-a' });
  });

  it('charges the page price for the first page as well', () => {
    // 1 letter, 3 pages: 120 + 3 * 30 = 210.
    expect(quoteTransaction('pingen-letter-b2', 1, 3).total).toBe(210);
  });

  it('charges every page of every letter', () => {
    // 2 letters, 5 pages in total: 2 * 120 + 5 * 30 = 390.
    expect(quoteTransaction('pingen-letter-b2', 2, 5).total).toBe(2 * 120 + 5 * 30);
  });

  it('charges the page price on every letter that has exactly one page', () => {
    expect(quoteTransaction('pingen-letter-b2', 4, 4).total).toBe(4 * (120 + 30));
  });

  it('reports the unit and page prices next to the total', () => {
    expect(quoteTransaction('pingen-letter-b2', 2, 5)).toEqual({
      product: 'pingen-letter-b2', units: 2, pages: 5, unitPrice: 120, pagePrice: 30, total: 390,
    });
  });

  it('rejects fewer pages than letters', () => {
    expect(() => quoteTransaction('pingen-letter-b2', 2, 1)).toThrow(RangeError);
  });

  it('rejects zero or non-integer letters and pages', () => {
    expect(() => quoteTransaction('pingen-letter-b2', 0, 0)).toThrow(RangeError);
    expect(() => quoteTransaction('pingen-letter-b2', 1.5, 2)).toThrow(RangeError);
    expect(() => quoteTransaction('pingen-letter-b2', 1, 2.5)).toThrow(RangeError);
  });

  it('bounds a prepaid top-up between CHF 50 and CHF 5000 (Rappen)', () => {
    expect(MIN_TOPUP).toBe(5000);
    expect(MAX_TOPUP).toBe(500000);
  });
});

describe('transactionAmount', () => {
  it('charges units plus the pages beyond the included ones', () => {
    expect(transactionAmount({ perUnit: 120, perPage: 30, includedPages: 0 }, 1, 2)).toBe(180);
    expect(transactionAmount({ perUnit: 120, perPage: 30, includedPages: 1 }, 2, 3)).toBe(270);
    expect(transactionAmount({ perUnit: 120, perPage: 30, includedPages: 2 }, 1, 1)).toBe(120);
  });
});

describe('optionBlocks', () => {
  it('maps every priced option and returns [] for the unmapped or unknown', () => {
    expect(Object.keys(ADD_ON_BLOCKS).sort()).toEqual(Object.keys(ADD_ON_PRICES).sort());
    expect(optionBlocks('buchhaltung')).toEqual(['finance']);
    expect(optionBlocks('kostenrechnung')).toEqual(['cost-accounting']);
    expect(optionBlocks('spesen-ocr')).toEqual(['expense']);
    expect(optionBlocks('anlagen')).toEqual(['asset']);
    expect(optionBlocks('logbuch')).toEqual(['trip']);
    expect(optionBlocks('crm')).toEqual(['business']);
    expect(optionBlocks('lohnbuchhaltung')).toEqual([]);
    expect(optionBlocks('projekte-zeiterfassung')).toEqual([]);
    expect(optionBlocks('shop')).toEqual([]);
    expect(optionBlocks('nope')).toEqual([]);
    expect(optionBlocks('toString')).toEqual([]);
  });
  it('reads a supplied mapping', () => {
    expect(optionBlocks('crm', { crm: ['crm', 'person'] })).toEqual(['crm', 'person']);
  });
});
