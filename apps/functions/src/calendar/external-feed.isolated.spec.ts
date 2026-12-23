import { describe, expect, it } from 'vitest';

import { parseFeedIsolated } from './external-feed.isolated';
import { ParsedFeed } from './external-feed.logic';

const WINDOW = { from: '20270101', to: '20281231' };
const ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:a', 'DTSTART:20270115T170000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

describe('parseFeedIsolated', () => {
  it('returns the parse result when the parse finishes in time', async () => {
    const result = await parseFeedIsolated(ICS, WINDOW, 'cal1');
    expect(result.timedOut).toBe(false);
    expect(result.drafts.map(d => d.startTime)).toEqual(['18:00']);
  });

  it('interrupts a parse that never returns and reports it as truncated', async () => {
    const spin = (): ParsedFeed => {
      for (;;) {
        /* a hang inside one ical.js next() looks like this */
      }
    };
    const started = Date.now();
    const result = await parseFeedIsolated(ICS, WINDOW, 'cal1', 200, spin);
    expect(result).toEqual({ drafts: [], skipped: 0, truncated: true, timedOut: true });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('passes an ordinary error of the parse through', async () => {
    await expect(parseFeedIsolated('not a calendar', WINDOW, 'cal1')).rejects.toThrow();
  });
});
