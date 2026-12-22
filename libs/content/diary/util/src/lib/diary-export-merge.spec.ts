import { describe, expect, it } from 'vitest';
import { AvatarInfo, DiaryModel } from '@okr/shared-models';
import { customLocationAvatar, customPersonAvatar, diaryAvatarName } from './diary-avatar.util';
import { DiaryExportContext, toDiaryFile } from './diary-export';
import { changedExportParts, mergeDiaryFile } from './diary-export-merge';
import { parseDiaryMarkdown } from './diary-parse';
import { renderDiaryMarkdown } from './diary-render';
import { DIARY_FIXTURES } from './fixtures/diary-fixtures';

const slug = (a: AvatarInfo): string => diaryAvatarName(a).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const ctx: DiaryExportContext = { personSlug: slug, locationSlug: slug, tripSlug: (k) => k.split('__').pop() ?? '' };

function model(patch: Partial<DiaryModel>): DiaryModel {
  return { ...new DiaryModel('bka'), date: '20260816', status: 'final', ...patch } as DiaryModel;
}

/** The app's view of fixture 0. */
const FULL = model({
  locations: [customLocationAvatar('Musterdorf ZH'), customLocationAvatar('nachbarort')],
  people: [customPersonAvatar('anna'), customPersonAvatar('bruno')],
  events: ['sommerfest'],
  weather: { code: 3, min: 21.8, max: 31.7, precip: 0, sunrise: '06:23', sunset: '20:35' },
  text: 'Erster Absatz.\n\nZweiter Absatz.',
  done: ['Erste Aufgabe', 'Zweite Aufgabe'],
});

const F0 = DIARY_FIXTURES[0].text;
const FOOTER = DIARY_FIXTURES[DIARY_FIXTURES.length - 1].text;

function merged(text: string, m: DiaryModel, parts: ReturnType<typeof changedExportParts>): string {
  return renderDiaryMarkdown(mergeDiaryFile(parseDiaryMarkdown(text), toDiaryFile(m, ctx), parts));
}

function changedLines(a: string, b: string): string[] {
  const x = a.split('\n');
  const y = b.split('\n');
  return y.filter((line, i) => x[i] !== line);
}

describe('changedExportParts', () => {
  it('ignores fields the file does not carry', () => {
    const after = { ...FULL, albumKeys: ['x'], index: 'n:1', driveFolderId: 'abc', media: ['a.jpg'] } as DiaryModel;
    expect(changedExportParts(FULL, after)).toEqual([]);
  });

  it('sees an appended event and a done line', () => {
    expect(changedExportParts(FULL, { ...FULL, events: ['sommerfest', 'jass'] })).toEqual(['events']);
    expect(changedExportParts(FULL, { ...FULL, done: [...FULL.done, 'Dritte'] })).toEqual(['done']);
  });

  it('of a new doc is every part', () => {
    expect(changedExportParts(undefined, FULL)).toHaveLength(11);
  });
});

describe('mergeDiaryFile', () => {
  it('with no parts returns every fixture unchanged', () => {
    for (const f of DIARY_FIXTURES) {
      expect(merged(f.text, FULL, [])).toBe(f.text);
    }
  });

  it('of status touches one line', () => {
    const out = merged(F0, { ...FULL, status: 'draft' }, ['status']);
    expect(changedLines(F0, out)).toEqual(['status: draft']);
    expect(out.length).toBe(F0.length);
  });

  it('of text keeps the nav line, the Erledigt section and the footer', () => {
    const out = merged(F0, { ...FULL, text: 'Neu.' }, ['text']);
    expect(out).toBe(F0.replace('Erster Absatz.\n\nZweiter Absatz.', 'Neu.'));
    const footer = merged(FOOTER, model({ text: 'Neu.' }), ['text']);
    expect(footer).toBe(FOOTER.replace('Ein Absatz aus dem gescannten Original.', 'Neu.'));
  });

  it('of unchanged text is byte-exact', () => {
    expect(merged(F0, FULL, ['text', 'done'])).toBe(F0);
    expect(merged(FOOTER, model({ text: 'Ein Absatz aus dem gescannten Original.' }), ['text'])).toBe(FOOTER);
  });

  it('appends a new done line in the file\'s own item style', () => {
    const out = merged(F0, { ...FULL, done: [...FULL.done, 'Dritte Aufgabe'] }, ['done']);
    expect(out).toBe(F0.replace('- [x] Zweite Aufgabe\n', '- [x] Zweite Aufgabe\n- [x] Dritte Aufgabe\n'));
    const nested = DIARY_FIXTURES[2].text;
    const items = ['Auftrag Elektriker', 'Sitzung organisieren', 'Termin verschoben', 'Neu'];
    expect(merged(nested, model({ done: items }), ['done'])).toBe(nested.replace('- Termin verschoben\n', '- Termin verschoben\n- Neu\n'));
  });

  it('adds an Erledigt section after the thoughts when the file had none', () => {
    const minimal = DIARY_FIXTURES[1].text;
    const out = merged(minimal, model({ text: 'Ein einzelner Absatz.', done: ['Eins'] }), ['done']);
    expect(out).toBe(`${minimal}\n## Erledigt\n\n- [x] Eins\n`);
  });

  it('inserts a missing key at its canonical place', () => {
    const out = merged(F0, { ...FULL, tripKey: 'bka__travel__reise' }, ['trip']);
    expect(out).toContain('sunset: "20:35"\ntrip: reise\npeople: [anna, bruno]');
  });

  it('drops a key the entry no longer has', () => {
    const out = merged(F0, { ...FULL, events: [] }, ['events']);
    expect(out).not.toContain('events:');
    expect(out).toContain('places: [musterdorf, nachbarort]\n---\n');
  });

  it('keeps unknown keys', () => {
    const legacy = DIARY_FIXTURES[4].text;
    const out = merged(legacy, model({ date: '20260331', events: ['x'] }), ['events']);
    expect(out).toContain('events: [x]\nimages:');
  });
});

describe('mergeDiaryFile — a full rewrite keeps what the model cannot know (final review)', () => {
  // every part but locations: the spec's slug function respells 'Musterdorf ZH' (accepted, plan Task 5)
  const ALL = changedExportParts(undefined, FULL).filter((p) => p !== 'locations');

  it('keeps the archive weather when the entry has no weather code', () => {
    const out = merged(F0, { ...FULL, weather: { code: -1, min: 21.8, max: 31.7, precip: 0, sunrise: '06:23', sunset: '20:35' } }, ALL);
    expect(out).toBe(F0);
  });

  it('keeps an empty events list and an active status', () => {
    const legacy = F0.replace('status: final', 'status: active').replace('events: [sommerfest]', 'events: []');
    expect(merged(legacy, { ...FULL, status: 'draft', events: [] }, ALL)).toBe(legacy);
  });
});

describe('mergeDiaryFile — deferred minors', () => {
  const file = (done: string) => `---
tags:
  - diary
date: 2026-08-16
status: final
people: []
---

## Persönliche Gedanken

Alt.

## Erledigt

${done}
`;

  it('leaves one blank line under an emptied thoughts heading', () => {
    const out = merged(file('- [x] Eins'), model({ text: '', done: ['Eins'] }), ['text']);
    expect(out).toContain('## Persönliche Gedanken\n\n## Erledigt\n');
  });

  it('ends an emptied last thoughts section with one newline', () => {
    const last = file('- [x] Eins').replace(/\n## Erledigt[\s\S]*$/, '');
    expect(merged(last, model({ text: '' }), ['text'])).toMatch(/## Persönliche Gedanken\n$/);
  });

  it('removes a done item without touching sub-headings and prose', () => {
    const before = file('- [x] Eins\n- [x] Zwei\n\n### Garten\n\nNotiz.\n\n- [x] Drei');
    const out = merged(before, model({ done: ['Eins', 'Drei'] }), ['done']);
    expect(out).toContain('## Erledigt\n\n- [x] Eins\n\n### Garten\n\nNotiz.\n\n- [x] Drei\n');
  });

  it('keeps the prose of an Erledigt section when its last item goes', () => {
    const out = merged(file('Ein guter Tag.\n\n- [x] Eins'), model({ done: [] }), ['done']);
    expect(out).toContain('## Erledigt\n\nEin guter Tag.\n');
    expect(out).not.toContain('Eins');
  });
});
