import { describe, expect, it } from 'vitest';

import { DESCRIPTION_LENGTH, NAME_LENGTH } from '@okr/shared-constants';

import { parseFeedIsolated } from './external-feed.isolated';
import { ExternalDraft, externalOkey, MAX_EXTERNAL_DRAFTS, parseFeed } from './external-feed.logic';

const WINDOW = { from: '20270101', to: '20281231' };
const CAL = 'cal1';

const VTIMEZONE_ZURICH = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Zurich',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'TZNAME:CEST',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'TZNAME:CET',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
].join('\r\n');

function vevent(lines: string[]): string {
  return ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
}

function feed(events: string[], withTimezone = true): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...(withTimezone ? [VTIMEZONE_ZURICH] : []), ...events, 'END:VCALENDAR'].join('\r\n');
}

function single(lines: string[], window = WINDOW): ExternalDraft {
  const result = parseFeed(feed([vevent(lines)]), window, CAL);
  expect(result.drafts).toHaveLength(1);
  return result.drafts[0];
}

describe('parseFeed — times', () => {
  it('converts a TZID=Europe/Zurich event and takes the duration from DTEND', () => {
    const d = single(['UID:a', 'SUMMARY:Training', 'DTSTART;TZID=Europe/Zurich:20270115T180000', 'DTEND;TZID=Europe/Zurich:20270115T193000']);
    expect(d.startDate).toBe('20270115');
    expect(d.startTime).toBe('18:00');
    expect(d.durationMinutes).toBe(90);
    expect(d.fullDay).toBe(false);
    expect(d.endDate).toBe('');
    expect(d.externalUid).toBe('a');
  });

  it('takes the duration from DURATION', () => {
    const d = single(['UID:a', 'DTSTART;TZID=Europe/Zurich:20270115T180000', 'DURATION:PT45M']);
    expect(d.durationMinutes).toBe(45);
  });

  it('treats a TZID without VTIMEZONE in the feed as Zurich wall clock', () => {
    const result = parseFeed(feed([vevent(['UID:a', 'DTSTART;TZID=Europe/Zurich:20270715T180000', 'DTEND;TZID=Europe/Zurich:20270715T190000'])], false), WINDOW, CAL);
    expect(result.drafts[0].startTime).toBe('18:00');
    expect(result.drafts[0].durationMinutes).toBe(60);
  });

  it('treats an unknown TZID as Zurich wall clock and keeps the event', () => {
    const d = single(['UID:a', 'DTSTART;TZID=Mars/Olympus:20270115T180000']);
    expect(d.startTime).toBe('18:00');
  });

  it('converts UTC times to Zurich summer and winter time', () => {
    expect(single(['UID:a', 'DTSTART:20270715T170000Z']).startTime).toBe('19:00');
    expect(single(['UID:a', 'DTSTART:20270115T170000Z']).startTime).toBe('18:00');
  });

  it('moves a UTC time across midnight to the next Zurich day', () => {
    const d = single(['UID:a', 'DTSTART:20270715T230000Z']);
    expect(d.startDate).toBe('20270716');
    expect(d.startTime).toBe('01:00');
  });

  it('reads a floating time as Zurich wall clock', () => {
    expect(single(['UID:a', 'DTSTART:20270115T180000']).startTime).toBe('18:00');
  });

  it('maps a one-day VALUE=DATE event to fullDay without endDate', () => {
    const d = single(['UID:a', 'DTSTART;VALUE=DATE:20270115', 'DTEND;VALUE=DATE:20270116']);
    expect(d.fullDay).toBe(true);
    expect(d.startDate).toBe('20270115');
    expect(d.startTime).toBe('');
    expect(d.endDate).toBe('');
    expect(d.durationMinutes).toBe(1440);
  });

  it('maps a multi-day VALUE=DATE event to an inclusive endDate', () => {
    const d = single(['UID:a', 'DTSTART;VALUE=DATE:20270710', 'DTEND;VALUE=DATE:20270717']);
    expect(d.fullDay).toBe(true);
    expect(d.startDate).toBe('20270710');
    expect(d.endDate).toBe('20270716');
  });
});

describe('parseFeed — recurrence', () => {
  const series = [
    vevent([
      'UID:series',
      'SUMMARY:Rudern',
      'DTSTART;TZID=Europe/Zurich:20271014T180000',
      'DTEND;TZID=Europe/Zurich:20271014T193000',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'EXDATE;TZID=Europe/Zurich:20271021T180000',
    ]),
    vevent(['UID:series', 'SUMMARY:Rudern (später)', 'RECURRENCE-ID;TZID=Europe/Zurich:20271028T180000', 'DTSTART;TZID=Europe/Zurich:20271028T190000', 'DTEND;TZID=Europe/Zurich:20271028T203000']),
  ];

  it('expands RRULE with EXDATE and a moved occurrence across the DST switch', () => {
    const { drafts, skipped } = parseFeed(feed(series), WINDOW, CAL);
    expect(skipped).toBe(0);
    const byDate = Object.fromEntries(drafts.map(d => [d.startDate, d]));
    expect(Object.keys(byDate).sort()).toEqual(['20271014', '20271028', '20271104']);
    expect(byDate['20271014'].startTime).toBe('18:00');
    expect(byDate['20271028'].startTime).toBe('19:00');
    expect(byDate['20271028'].name).toBe('Rudern (später)');
    // 2027-10-31 is the switch to winter time; the wall clock stays 18:00
    expect(byDate['20271104'].startTime).toBe('18:00');
    expect(byDate['20271104'].durationMinutes).toBe(90);
    expect(new Set(drafts.map(d => d.okey)).size).toBe(3);
    expect(new Set(drafts.map(d => d.externalUid)).size).toBe(3);
    for (const d of drafts) expect(d.externalUid.startsWith('series#')).toBe(true);
  });

  it('gives an occurrence the same okey whether or not it is overridden', () => {
    const withOverride = parseFeed(feed(series), WINDOW, CAL).drafts.find(d => d.startDate === '20271028');
    const withoutOverride = parseFeed(feed([series[0]]), WINDOW, CAL).drafts.find(d => d.startDate === '20271028');
    expect(withOverride?.okey).toBe(withoutOverride?.okey);
    expect(withOverride?.contentHash).not.toBe(withoutOverride?.contentHash);
  });

  it('keeps only occurrences inside the window for an open-ended RRULE', () => {
    const { drafts } = parseFeed(feed([vevent(['UID:daily', 'DTSTART;TZID=Europe/Zurich:20200101T080000', 'RRULE:FREQ=DAILY'])]), { from: '20270110', to: '20270115' }, CAL);
    expect(drafts.map(d => d.startDate)).toEqual(['20270110', '20270111', '20270112', '20270113', '20270114', '20270115']);
  });

  it('drops a single event outside the window', () => {
    const { drafts } = parseFeed(feed([vevent(['UID:old', 'DTSTART:20200115T180000'])]), WINDOW, CAL);
    expect(drafts).toHaveLength(0);
  });

  it('keeps a multi-day event that started before the window but reaches into it', () => {
    const { drafts } = parseFeed(feed([vevent(['UID:camp', 'DTSTART;VALUE=DATE:20261228', 'DTEND;VALUE=DATE:20270104'])]), WINDOW, CAL);
    expect(drafts).toHaveLength(1);
    expect(drafts[0].endDate).toBe('20270103');
  });

  it('imports two overrides of the same UID without a master as two events', () => {
    const { drafts } = parseFeed(
      feed([
        vevent(['UID:x', 'RECURRENCE-ID;TZID=Europe/Zurich:20270115T180000', 'DTSTART;TZID=Europe/Zurich:20270115T180000']),
        vevent(['UID:x', 'RECURRENCE-ID;TZID=Europe/Zurich:20270122T180000', 'DTSTART;TZID=Europe/Zurich:20270122T190000']),
      ]),
      WINDOW,
      CAL,
    );
    expect(drafts).toHaveLength(2);
    expect(drafts[0].okey).not.toBe(drafts[1].okey);
  });
});

describe('parseFeed — invalid entries and limits', () => {
  it('skips an event without UID', () => {
    const result = parseFeed(feed([vevent(['DTSTART:20270115T180000']), vevent(['UID:ok', 'DTSTART:20270115T180000'])]), WINDOW, CAL);
    expect(result.skipped).toBe(1);
    expect(result.drafts).toHaveLength(1);
  });

  it('skips an event without DTSTART', () => {
    const result = parseFeed(feed([vevent(['UID:nostart', 'SUMMARY:x'])]), WINDOW, CAL);
    expect(result.skipped).toBe(1);
    expect(result.drafts).toHaveLength(0);
  });

  it('caps the drafts and reports the truncation', () => {
    const events = Array.from({ length: MAX_EXTERNAL_DRAFTS + 1 }, (_, i) => vevent([`UID:e${i}`, 'DTSTART:20270115T180000']));
    const result = parseFeed(feed(events), WINDOW, CAL);
    expect(MAX_EXTERNAL_DRAFTS).toBe(2000);
    expect(result.drafts).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('is not truncated below the cap', () => {
    expect(parseFeed(feed([vevent(['UID:a', 'DTSTART:20270115T180000'])]), WINDOW, CAL).truncated).toBe(false);
  });
});

describe('parseFeed — fields', () => {
  it('maps STATUS:CANCELLED and leaves attendees and organizer out', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', 'STATUS:CANCELLED', 'ORGANIZER;CN=Boss:mailto:boss@example.com', 'ATTENDEE;CN=Anna:mailto:anna@example.com']);
    expect(d.state).toBe('cancelled');
    expect(JSON.stringify(d)).not.toContain('anna@example.com');
    expect(JSON.stringify(d)).not.toContain('boss@example.com');
  });

  it('defaults the state to definitive', () => {
    expect(single(['UID:a', 'DTSTART:20270115T180000', 'STATUS:CONFIRMED']).state).toBe('definitive');
  });

  it('turns an HTML description into plain text', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', 'DESCRIPTION:<p>Hallo <b>Welt</b></p>']);
    expect(d.description).toBe('Hallo Welt');
  });

  it('keeps a plain description with its line breaks', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', 'DESCRIPTION:Zeile 1\\nZeile 2 & mehr']);
    expect(d.description).toBe('Zeile 1\nZeile 2 & mehr');
  });

  it('maps LOCATION to a free-text location', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', 'LOCATION:Bootshaus\\, Seestrasse 1']);
    expect(d.locations).toHaveLength(1);
    expect(d.locations[0].key).toBe('');
    expect(d.locations[0].name1).toBe('Bootshaus, Seestrasse 1');
    expect(d.locations[0].label).toBe('Bootshaus, Seestrasse 1');
    expect(d.locations[0].modelType).toBe('location');
  });

  it('has no location without LOCATION', () => {
    expect(single(['UID:a', 'DTSTART:20270115T180000']).locations).toEqual([]);
  });

  it('keeps only https URLs', () => {
    expect(single(['UID:a', 'DTSTART:20270115T180000', 'URL:http://example.com/x']).url).toBe('');
    expect(single(['UID:a', 'DTSTART:20270115T180000', 'URL:https://example.com/x']).url).toBe('https://example.com/x');
  });

  it('truncates name and description to the calevent form limits', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', `SUMMARY:${'n'.repeat(NAME_LENGTH + 30)}`, `DESCRIPTION:${'d'.repeat(DESCRIPTION_LENGTH + 10)}`]);
    expect(d.name).toHaveLength(NAME_LENGTH);
    expect(d.description).toHaveLength(DESCRIPTION_LENGTH);
  });

  it('is deterministic: same input, same okey and contentHash', () => {
    const ics = feed([vevent(['UID:a', 'SUMMARY:x', 'DTSTART:20270115T180000'])]);
    const a = parseFeed(ics, WINDOW, CAL).drafts[0];
    const b = parseFeed(ics, WINDOW, CAL).drafts[0];
    expect(a.okey).toBe(b.okey);
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.okey).toBe(externalOkey(CAL, 'a', ''));
  });

  it('changes contentHash when a field changes', () => {
    const a = single(['UID:a', 'SUMMARY:x', 'DTSTART:20270115T180000']);
    const b = single(['UID:a', 'SUMMARY:y', 'DTSTART:20270115T180000']);
    expect(a.okey).toBe(b.okey);
    expect(a.contentHash).not.toBe(b.contentHash);
  });
});

const VTIMEZONE_NEW_YORK = [
  'BEGIN:VTIMEZONE',
  'TZID:America/New_York',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'TZNAME:EDT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'TZNAME:EST',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
].join('\r\n');

describe('parseFeed — real time zone conversion (fix round 1)', () => {
  it('converts a New York time with its VTIMEZONE to Zurich wall clock', () => {
    const ics = feed([VTIMEZONE_NEW_YORK, vevent(['UID:ny', 'DTSTART;TZID=America/New_York:20270115T120000', 'DTEND;TZID=America/New_York:20270115T130000'])]);
    const { drafts } = parseFeed(ics, WINDOW, CAL);
    expect(drafts[0].startTime).toBe('18:00');
    expect(drafts[0].durationMinutes).toBe(60);
  });

  it('keeps UTC series occurrences as instants across the Zurich DST switch', () => {
    const { drafts } = parseFeed(feed([vevent(['UID:utc', 'DTSTART:20271028T160000Z', 'RRULE:FREQ=WEEKLY;COUNT=2'])]), WINDOW, CAL);
    expect(drafts.map(d => [d.startDate, d.startTime])).toEqual([
      ['20271028', '18:00'],
      ['20271104', '17:00'],
    ]);
  });
});

describe('parseFeed — expansion limits (fix round 1)', () => {
  it('skips a rule no date can satisfy instead of hanging', () => {
    const started = Date.now();
    const result = parseFeed(feed([vevent(['UID:never', 'DTSTART:20270101T080000', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30']), vevent(['UID:ok', 'DTSTART:20270115T180000'])]), WINDOW, CAL);
    expect(result.skipped).toBe(1);
    expect(result.drafts.map(d => d.externalUid)).toEqual(['ok']);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('skips a rule whose negative month day fits no month of BYMONTH', () => {
    expect(parseFeed(feed([vevent(['UID:never', 'DTSTART:20270101T080000', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=-31'])]), WINDOW, CAL).skipped).toBe(1);
  });

  it('still imports a leap-day rule', () => {
    const { drafts, skipped } = parseFeed(feed([vevent(['UID:leap', 'DTSTART:20240229T080000', 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29'])]), WINDOW, CAL);
    expect(skipped).toBe(0);
    expect(drafts.map(d => d.startDate)).toEqual(['20280229']);
  });

  it.each(['SECONDLY', 'MINUTELY', 'HOURLY'])('skips FREQ=%s', freq => {
    const started = Date.now();
    const result = parseFeed(feed([vevent(['UID:fast', 'DTSTART:20270101T080000', `RRULE:FREQ=${freq}`])]), WINDOW, CAL);
    expect(result.skipped).toBe(1);
    expect(result.drafts).toHaveLength(0);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('imports a daily rule that started in 1970 with the default budget', () => {
    const { drafts, truncated } = parseFeed(feed([vevent(['UID:old', 'DTSTART:19700101T080000', 'RRULE:FREQ=DAILY'])]), { from: '20270110', to: '20270112' }, CAL);
    expect(truncated).toBe(false);
    expect(drafts.map(d => d.startDate)).toEqual(['20270110', '20270111', '20270112']);
  });

  it('reports an exhausted iteration budget as truncated and stops all expansion', () => {
    const ics = feed([
      vevent(['UID:old', 'DTSTART:19700101T080000', 'RRULE:FREQ=DAILY']),
      vevent(['UID:later', 'DTSTART:20270111T080000', 'RRULE:FREQ=DAILY;COUNT=2']),
    ]);
    const result = parseFeed(ics, { from: '20270110', to: '20270112' }, CAL, { maxIterations: 100 });
    expect(result.truncated).toBe(true);
    expect(result.drafts.some(d => d.externalUid.startsWith('old#'))).toBe(false);
  });

  it('reports an exceeded time budget as truncated', () => {
    let clock = 0;
    const now = (): number => (clock += 1000);
    const result = parseFeed(feed([vevent(['UID:old', 'DTSTART:19700101T080000', 'RRULE:FREQ=DAILY'])]), { from: '20270110', to: '20270112' }, CAL, { maxMillis: 5000, now });
    expect(result.truncated).toBe(true);
  });

  it('bounds a huge HTML description before converting it', () => {
    const huge = '<p>' + 'x'.repeat(DESCRIPTION_LENGTH * 50) + '</p>';
    const started = Date.now();
    const d = single(['UID:a', 'DTSTART:20270115T180000', `DESCRIPTION:${huge}`]);
    expect(d.description).toHaveLength(DESCRIPTION_LENGTH);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('converts HTML with entities, breaks and lists, and drops scripts', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', 'DESCRIPTION:<p>A &amp; B<br>C</p><ul><li>eins</li></ul><script>alert(1)</script>']);
    expect(d.description).toBe('A & B\nC\n\n- eins');
  });

  it('does not degrade on long runs of blanks in HTML', () => {
    const started = Date.now();
    const d = single(['UID:a', 'DTSTART:20270115T180000', `DESCRIPTION:<p>a${' '.repeat(DESCRIPTION_LENGTH * 4)}b</p>`]);
    expect(d.description.startsWith('a')).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

/** Under a hard limit, so a rule that still hangs fails the test instead of the run (fix round 2). */
async function isolated(lines: string[], extra: string[] = []) {
  const result = await parseFeedIsolated(feed([...extra, vevent(lines)]), WINDOW, CAL, 3000);
  expect(result.timedOut).toBe(false);
  return result;
}

// 2027-01-04 is a Monday
describe('parseFeed — RRULE allowlist (fix round 2)', () => {
  it.each([
    'FREQ=DAILY;INTERVAL=7;BYDAY=TU',
    'FREQ=DAILY;INTERVAL=14;BYDAY=TU,WE',
    'FREQ=DAILY;BYDAY=1MO',
    'FREQ=WEEKLY;BYDAY=2TU',
    'FREQ=DAILY;BYWEEKNO=1',
    'FREQ=DAILY;BYSETPOS=1;BYDAY=MO,TU',
    'FREQ=WEEKLY;BYSETPOS=1;BYDAY=MO,TU',
    'FREQ=DAILY;BYHOUR=8',
    'FREQ=WEEKLY;BYMINUTE=0',
    'FREQ=DAILY;BYSECOND=0',
    'FREQ=WEEKLY;INTERVAL=1001',
  ])('skips %s', async rule => {
    const result = await isolated(['UID:r', 'DTSTART;TZID=Europe/Zurich:20270104T180000', `RRULE:${rule}`]);
    expect(result.skipped).toBe(1);
    expect(result.drafts).toHaveLength(0);
  });

  it.each([
    ['FREQ=DAILY;INTERVAL=7;BYDAY=MO', 4],
    ['FREQ=DAILY;INTERVAL=2;BYDAY=TU', 4],
    ['FREQ=WEEKLY;INTERVAL=1000', 1],
    // ical.js normalises INTERVAL <= 0 to 1 while parsing, so it can only ever be a plain daily rule
    ['FREQ=DAILY;INTERVAL=0', 4],
    ['FREQ=MONTHLY;BYDAY=1MO', 4],
    ['FREQ=YEARLY;BYMONTH=1;BYDAY=-1MO', 4],
  ])('still imports %s', async (rule, count) => {
    const result = await isolated(['UID:r', 'DTSTART;TZID=Europe/Zurich:20270104T180000', `RRULE:${rule};COUNT=${count}`]);
    expect(result.skipped).toBe(0);
    expect(result.drafts.length).toBeGreaterThan(0);
  });
});

function vtimezone(tzid: string, rule: string): string {
  return ['BEGIN:VTIMEZONE', `TZID:${tzid}`, 'BEGIN:STANDARD', 'TZOFFSETFROM:+0500', 'TZOFFSETTO:+0500', 'DTSTART:19701025T030000', `RRULE:${rule}`, 'END:STANDARD', 'END:VTIMEZONE'].join('\r\n');
}

describe('parseFeed — VTIMEZONE rules (fix round 2)', () => {
  it('uses a VTIMEZONE whose rule is a plain yearly rule', async () => {
    const result = await isolated(['UID:t', 'DTSTART;TZID=Test/Plus5:20270115T180000'], [vtimezone('Test/Plus5', 'FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU')]);
    expect(result.drafts[0].startTime).toBe('14:00'); // 18:00 at +05 = 13:00 UTC = 14:00 CET
  });

  it.each(['FREQ=DAILY', 'FREQ=YEARLY;INTERVAL=2;BYMONTH=10;BYDAY=-1SU', 'FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;BYSETPOS=1', 'FREQ=YEARLY;BYDAY=-1SU', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30'])(
    'drops a VTIMEZONE with rule %s and reads its times as Zurich wall clock',
    async rule => {
      const result = await isolated(['UID:t', 'DTSTART;TZID=Test/Bad:20270115T180000'], [vtimezone('Test/Bad', rule)]);
      expect(result.skipped).toBe(0);
      expect(result.drafts[0].startTime).toBe('18:00');
    },
  );
});

describe('parseFeed — HTML links (fix round 2)', () => {
  it('keeps link targets and image alt text', () => {
    const d = single(['UID:a', 'DTSTART:20270115T180000', 'DESCRIPTION:<p>Infos <a href="https://example.com/x">hier</a> und <a href="https://example.com/y">https://example.com/y</a> <img alt="Plan" src="p.png"></p>']);
    expect(d.description).toBe('Infos hier (https://example.com/x) und https://example.com/y Plan');
  });
});

describe('externalOkey', () => {
  it('is 20 base62 characters and depends on every part', () => {
    const k = externalOkey('cal1', 'uid', '');
    expect(k).toMatch(/^[0-9A-Za-z]{20}$/);
    expect(externalOkey('cal2', 'uid', '')).not.toBe(k);
    expect(externalOkey('cal1', 'uid2', '')).not.toBe(k);
    expect(externalOkey('cal1', 'uid', '20270115T170000Z')).not.toBe(k);
  });
});

describe('parseFeed size bounds (security S3)', () => {
  it('skips a VEVENT whose UID is longer than 512 characters', () => {
    const ics = feed([
      vevent([`UID:${'u'.repeat(513)}`, 'DTSTART:20270115T180000']),
      vevent([`UID:${'v'.repeat(512)}`, 'DTSTART:20270116T180000']),
    ]);
    const r = parseFeed(ics, WINDOW, CAL);
    expect(r.drafts.map((d) => d.externalUid)).toEqual(['v'.repeat(512)]);
    expect(r.skipped).toBe(1);
  });

  it('drops a URL longer than 2048 characters', () => {
    const long = `https://example.org/${'a'.repeat(2049 - 'https://example.org/'.length)}`;
    const ok = `https://example.org/${'a'.repeat(2048 - 'https://example.org/'.length)}`;
    expect(single(['UID:l', 'DTSTART:20270115T180000', `URL:${long}`]).url).toBe('');
    expect(single(['UID:k', 'DTSTART:20270115T180000', `URL:${ok}`]).url).toBe(ok);
  });
});
