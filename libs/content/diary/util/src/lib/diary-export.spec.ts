import { describe, expect, it } from 'vitest';
import { AvatarInfo, DiaryModel } from '@okr/shared-models';
import { customLocationAvatar, customPersonAvatar, diaryAvatarName } from './diary-avatar.util';
import { DIARY_FILE_NAME } from './diary-file';
import {
  DIARY_FRONTMATTER_ORDER,
  DiaryExportContext,
  diaryDayFolderName,
  diaryFileName,
  toDiaryFile,
  wmoEmoji,
} from './diary-export';
import { parseDiaryMarkdown } from './diary-parse';
import { renderDiaryMarkdown } from './diary-render';
import { DIARY_FIXTURES } from './fixtures/diary-fixtures';

const slug = (a: AvatarInfo): string =>
  diaryAvatarName(a).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const ctx: DiaryExportContext = {
  personSlug: slug,
  locationSlug: (a) => (diaryAvatarName(a) === 'Musterdorf ZH' ? 'musterdorf' : slug(a)),
  tripSlug: (key) => key.split('__').pop() ?? '',
};

function person(name: string): AvatarInfo {
  return customPersonAvatar(name);
}

function model(patch: Partial<DiaryModel>): DiaryModel {
  return { ...new DiaryModel('bka'), date: '20260203', status: 'final', ...patch } as DiaryModel;
}

const MINIMAL = model({
  locations: [customLocationAvatar('Musterdorf ZH')],
  people: [person('anna')],
  weather: { code: 61, min: 5.1, max: 9.1, precip: 18.2, sunrise: '07:54', sunset: '17:22' },
  text: 'Ein einzelner Absatz.',
});

const FULL = model({
  date: '20260816',
  locations: [customLocationAvatar('Musterdorf ZH'), customLocationAvatar('nachbarort')],
  people: [person('anna'), person('bruno')],
  events: ['sommerfest'],
  weather: { code: 3, min: 21.8, max: 31.7, precip: 0, sunrise: '06:23', sunset: '20:35' },
  text: 'Erster Absatz.\n\nZweiter Absatz.',
  done: ['Erste Aufgabe', 'Zweite Aufgabe'],
});

function render(m: DiaryModel): string {
  return renderDiaryMarkdown(toDiaryFile(m, ctx));
}

function keys(m: DiaryModel): string[] {
  return toDiaryFile(m, ctx).frontmatter.map((e) => e.key);
}

describe('toDiaryFile', () => {
  it('renders the minimal fixture byte for byte', () => {
    expect(render(MINIMAL)).toBe(DIARY_FIXTURES[1].text);
  });

  it('renders the first fixture without its nav line', () => {
    const withoutNav = DIARY_FIXTURES[0].text.replace(/\n← [^\n]*→\n/, '');
    expect(render(FULL)).toBe(withoutNav);
  });

  it('keeps the canonical key order', () => {
    for (const m of [MINIMAL, FULL, model({ title: 'T', tripKey: 'bka__travel__x', events: ['e'] })]) {
      const order = keys(m).map((k) => DIARY_FRONTMATTER_ORDER.indexOf(k));
      expect(order.every((i) => i >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
    }
  });

  it('omits what the entry lacks', () => {
    const k = keys(model({ locations: [customLocationAvatar('A')] }));
    expect(k).not.toContain('title');
    expect(k).not.toContain('trip');
    expect(k).not.toContain('places');
    expect(k).not.toContain('events');
    for (const w of ['weather', 'weather_min', 'weather_max', 'weather_precip', 'sunrise', 'sunset']) {
      expect(k).not.toContain(w);
    }
    expect(render(model({}))).toContain('\npeople: []\n');
  });

  it('writes places for two or more locations, the main one included', () => {
    expect(render(FULL)).toContain('\nplaces: [musterdorf, nachbarort]\n');
  });

  it('writes the trip slug', () => {
    expect(render(model({ tripKey: 'bka__travel__20250600beispielreise' }))).toContain('\ntrip: 20250600beispielreise\n');
  });

  it('writes the weather line like the archive', () => {
    const text = render(FULL);
    expect(text).toContain('\nweather: "☁️ 22–32°C, 0 mm"\n');
    expect(text).toContain('\nweather_min: 21.8\n');
    expect(text).toContain('\nweather_precip: 0.0\n');
    expect(wmoEmoji(95)).toBe('⛈️');
    expect(wmoEmoji(42)).toBe('🌡️');
  });

  it('writes the tags as a block list starting with diary', () => {
    expect(render(model({ tags: '' }))).toContain('---\ntags:\n  - diary\ndate:');
    expect(render(model({ tags: 'diary,reise' }))).toContain('---\ntags:\n  - diary\n  - reise\ndate:');
    expect(render(model({ tags: 'reise' }))).toContain('---\ntags:\n  - diary\n  - reise\ndate:');
  });

  it('quotes a title YAML would misread', () => {
    expect(render(model({ title: 'Fazit: gut' }))).toContain('\ntitle: "Fazit: gut"\n');
    expect(render(model({ title: 'Tote Fische' }))).toContain('\ntitle: Tote Fische\n');
  });

  it('round-trips through parse and render', () => {
    for (const m of [MINIMAL, FULL, model({ title: 'x: y', tripKey: 'bka__travel__t' })]) {
      const text = render(m);
      expect(renderDiaryMarkdown(parseDiaryMarkdown(text))).toBe(text);
    }
  });
});

describe('diaryFileName', () => {
  it('appends the title in CamelCase with folded umlauts', () => {
    expect(diaryFileName({ date: '20260820', title: 'Tote Fische' })).toBe('20260820diaryToteFische.md');
    expect(diaryFileName({ date: '20260820', title: 'Über Zürich' })).toBe('20260820diaryUeberZuerich.md');
    expect(diaryFileName({ date: '20260820', title: '' })).toBe('20260820diary.md');
    expect(DIARY_FILE_NAME.test(diaryFileName({ date: '20260820', title: 'Über Zürich' }))).toBe(true);
  });
});

describe('diaryDayFolderName', () => {
  it('appends the German weekday', () => {
    expect(diaryDayFolderName('20260820')).toBe('20260820do');
    expect(diaryDayFolderName('20260816')).toBe('20260816so');
  });
});

describe('toDiaryFile — final review', () => {
  const ctx2: DiaryExportContext = { personSlug: (a) => a.label, locationSlug: (a) => a.label, tripSlug: () => '' };
  const m = (patch: Partial<DiaryModel>) => ({ ...new DiaryModel('bka'), date: '20260816', status: 'final', ...patch }) as DiaryModel;

  it('never exports a Jass line and quotes an event YAML would misread', () => {
    const jass = 'Jass Differenzler: Anna 40 : Beat 40 : Clara 90 · Unentschieden · Weis 0 : 0 : 0 · Match 0 : 0 : 0 · 4 Runden';
    const out = renderDiaryMarkdown(toDiaryFile(m({ events: ['sommerfest', jass, 'Treffen: Vorstand', 'a, b'] }), ctx2));
    expect(out).toContain('events: [sommerfest, "Treffen: Vorstand", "a, b"]\n');
    expect(out).not.toContain('Jass');
  });

  it('demotes a level-2 heading in the text so it stays inside the thoughts', () => {
    const out = renderDiaryMarkdown(toDiaryFile(m({ text: 'Morgen.\n\n## Abends\n\nSpät.' }), ctx2));
    expect(out).toContain('Morgen.\n\n### Abends\n\nSpät.\n');
  });
});

describe('toDiaryFile — scalars YAML would type', () => {
  const ctx3: DiaryExportContext = { personSlug: (a) => a.label, locationSlug: (a) => a.label, tripSlug: () => '' };
  const m = (title: string) => ({ ...new DiaryModel('bka'), date: '20260816', status: 'final', title }) as DiaryModel;
  it.each(['true', 'No', 'null', '~', '2026', '1.5', '-3', '2026-01-01', '0x1F', '.inf'])('quotes the title %s', (title) => {
    expect(renderDiaryMarkdown(toDiaryFile(m(title), ctx3))).toContain(`title: "${title}"\n`);
  });
  it('leaves an ordinary title bare', () => {
    expect(renderDiaryMarkdown(toDiaryFile(m('Tote Fische 2026'), ctx3))).toContain('title: Tote Fische 2026\n');
  });
});
