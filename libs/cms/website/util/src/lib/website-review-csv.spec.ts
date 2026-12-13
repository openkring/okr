import { describe, expect, it } from 'vitest';
import type { WebsiteReviewRow } from '@okr/cms-website-render';
import { reviewRowsToCsv } from './website-review-csv';

const headers = { siteId: 'Kennung', name: 'Name', yes: 'ja', no: 'nein', unknown: 'unbekannt' };

function row(over: Partial<WebsiteReviewRow> = {}): WebsiteReviewRow {
  return {
    siteId: 'scs', name: 'SCS', tenantId: 'scs', url: 'https://seeclub.org', isArchived: false,
    pages: { impressum: 'https://seeclub.org/impressum', privacy: null, terms: 'unknown', styleguide: null },
    cookieBannerEnabled: true, ...over,
  };
}

describe('reviewRowsToCsv', () => {
  it('starts with a BOM, uses ; and quotes every field', () => {
    const csv = reviewRowsToCsv([row()], headers);
    expect(csv.startsWith('﻿"Kennung";"Name";')).toBe(true);
    expect(csv.split('\r\n')[1].startsWith('"scs";"SCS";"scs";"https://seeclub.org";')).toBe(true);
  });

  it('writes a dash for the probe columns of an archived row', () => {
    const cells = reviewRowsToCsv([row({ isArchived: true, pages: { impressum: null, privacy: null, terms: null, styleguide: null } })], headers).split('\r\n')[1].split(';');
    expect(cells.slice(8, 12)).toEqual(['"–"', '"–"', '"–"', '"–"']);
  });

  it('quotes ; and doubles "', () => {
    const csv = reviewRowsToCsv([row({ name: 'A;B "C"' })], headers);
    expect(csv).toContain('"A;B ""C"""');
  });

  it('maps booleans and probes through the headers map', () => {
    const line = reviewRowsToCsv([row()], headers).split('\r\n')[1];
    expect(line.endsWith('"ja";"nein";"unbekannt";"nein";"ja"')).toBe(true);
  });

  it('shows a missing terms page as a dash, not as nein', () => {
    const line = reviewRowsToCsv([row({ pages: { impressum: null, privacy: null, terms: null, styleguide: null } })], headers).split('\r\n')[1];
    expect(line).toContain('"nein";"nein";"–";"nein"');
  });

  it('neutralises formula-looking fields', () => {
    expect(reviewRowsToCsv([row({ name: '=1+1' })], headers)).toContain('"\'=1+1"');
  });

  it('writes only the header line for no rows', () => {
    expect(reviewRowsToCsv([], headers).split('\r\n')).toHaveLength(1);
  });
});
