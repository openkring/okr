import { DiaryModel } from '@okr/shared-models';
import { diaryAvatarId, diaryAvatarName } from './diary-avatar.util';
import { DIARY_FRONTMATTER_ORDER, DONE_HEADING, THOUGHTS_HEADING } from './diary-export';
import { DiaryFile, DiaryFrontmatterEntry, DiarySection } from './diary-file';
import { hasDiaryWeather } from './diary-weather.util';

/**
 * Spec 1.34 Teilprojekt 4 — patch an EXISTING archive file with only the parts a save changed. Everything
 * else stays byte for byte: raw frontmatter values, unknown keys (`images`), the nav line, `## Bilder`, the
 * `*Original:*` footer, a missing final newline.
 */
export type DiaryExportPart =
  | 'tags' | 'date' | 'status' | 'title' | 'locations' | 'weather' | 'trip' | 'people' | 'events' | 'text' | 'done';

const ALL_PARTS: DiaryExportPart[] = ['tags', 'date', 'status', 'title', 'locations', 'weather', 'trip', 'people', 'events', 'text', 'done'];

const PART_KEYS: Partial<Record<DiaryExportPart, string[]>> = {
  tags: ['tags'], date: ['date'], status: ['status'], title: ['title'],
  locations: ['location', 'places'],
  weather: ['weather', 'weather_min', 'weather_max', 'weather_precip', 'sunrise', 'sunset'],
  trip: ['trip'], people: ['people'], events: ['events'],
};

/** The trailing provenance footer of a file converted from a PDF (2'268 of 2'477 archive files). */
const ORIGIN_FOOTER = /\n-{3}\n\*Original: \[[^\]]+\]\([^)]*\)\*\n?$/;
const DONE_ITEM = /^-\s+(?:\[[ xX]\]\s*)?(.+)$/;

function avatars(list: DiaryModel['people'] | undefined): string {
  return JSON.stringify((list ?? []).map((a) => [diaryAvatarId(a), diaryAvatarName(a)]));
}

function weatherOf(m: DiaryModel): string {
  const w = m.weather;
  return hasDiaryWeather(w) ? JSON.stringify([w.code, w.min, w.max, w.precip, w.sunrise, w.sunset]) : '';
}

const COMPARE: Record<DiaryExportPart, (m: DiaryModel) => string> = {
  tags: (m) => m.tags ?? '',
  date: (m) => m.date ?? '',
  status: (m) => m.status ?? '',
  title: (m) => m.title ?? '',
  locations: (m) => avatars(m.locations),
  weather: weatherOf,
  trip: (m) => m.tripKey ?? '',
  people: (m) => avatars(m.people),
  events: (m) => JSON.stringify(m.events ?? []),
  text: (m) => (m.text ?? '').trim(),
  done: (m) => JSON.stringify(m.done ?? []),
};

/** The parts whose exported fields differ; every part for a new document. */
export function changedExportParts(before: DiaryModel | undefined, after: DiaryModel): DiaryExportPart[] {
  if (!before) return [...ALL_PARTS];
  return ALL_PARTS.filter((part) => COMPARE[part](before) !== COMPARE[part](after));
}

const WEATHER_KEYS = PART_KEYS.weather ?? [];

/**
 * True when the existing value says what the model says, or more than the model can know, so a
 * rewrite of every part (the backlog) must leave it alone:
 * - weather keys while the model has no weather (`code -1`: the import never set a code);
 * - an empty list the model renders as no key (`events: []`);
 * - `status: active`, which the import read as `draft`.
 */
function keepsExisting(key: string, existingRaw: string, gen: DiaryFrontmatterEntry | undefined): boolean {
  if (!gen) return WEATHER_KEYS.includes(key) || existingRaw.trim() === '[]';
  return key === 'status' && existingRaw.trim() === 'active' && gen.raw.trim() === 'draft';
}

function mergeFrontmatter(existing: DiaryFrontmatterEntry[], generated: DiaryFrontmatterEntry[], keys: string[]): DiaryFrontmatterEntry[] {
  const result = existing.map((e) => ({ ...e }));
  for (const key of DIARY_FRONTMATTER_ORDER.filter((k) => keys.includes(k))) {
    const gen = generated.find((e) => e.key === key);
    const at = result.findIndex((e) => e.key === key);
    if (at >= 0 && keepsExisting(key, result[at].raw, gen)) continue;
    if (gen && at >= 0) {
      result[at] = { ...gen };
    } else if (!gen && at >= 0) {
      result.splice(at, 1);
    } else if (gen) {
      result.splice(insertionIndex(result, key), 0, { ...gen });
    }
  }
  return result;
}

/** After the nearest preceding canonical key present; else before the nearest following one; else at the end. */
function insertionIndex(entries: DiaryFrontmatterEntry[], key: string): number {
  const pos = DIARY_FRONTMATTER_ORDER.indexOf(key);
  for (let i = pos - 1; i >= 0; i--) {
    const at = entries.findIndex((e) => e.key === DIARY_FRONTMATTER_ORDER[i]);
    if (at >= 0) return at + 1;
  }
  for (let i = pos + 1; i < DIARY_FRONTMATTER_ORDER.length; i++) {
    const at = entries.findIndex((e) => e.key === DIARY_FRONTMATTER_ORDER[i]);
    if (at >= 0) return at;
  }
  return entries.length;
}

/** [start, end) of the run a `## ` heading owns: up to the next `## `-level heading. */
function runOf(sections: DiarySection[], heading: string): [number, number] | undefined {
  const start = sections.findIndex((s) => s.heading === heading);
  if (start < 0) return undefined;
  let end = start + 1;
  while (end < sections.length && !sections[end].heading.startsWith('## ')) end++;
  return [start, end];
}

function runContent(sections: DiarySection[], [start, end]: [number, number]): string {
  return sections.slice(start, end).map((s, i) => (i === 0 ? s.content : `${s.heading}${s.content}`)).join('');
}

/** Splits a run's content into leading newlines, body, trailing whitespace and the footer. */
function frame(content: string): { lead: string; body: string; tail: string; footer: string } {
  const footer = ORIGIN_FOOTER.exec(content)?.[0] ?? '';
  const rest = footer ? content.slice(0, content.length - footer.length) : content;
  const lead = /^\n*/.exec(rest)?.[0] ?? '';
  const tail = /\s*$/.exec(rest.slice(lead.length))?.[0] ?? '';
  return { lead, body: rest.slice(lead.length, rest.length - tail.length), tail, footer };
}

/** The done items of a run, in order (sub-headings skipped). */
function itemsOf(content: string): string[] {
  return content.split('\n').map((l) => DONE_ITEM.exec(l.trim())?.[1].trim()).filter((i): i is string => !!i);
}

function generatedText(generated: DiaryFile): string {
  const s = generated.sections.find((x) => x.heading === THOUGHTS_HEADING);
  return (s?.content ?? '').trim();
}

function generatedDone(generated: DiaryFile): string[] {
  const s = generated.sections.find((x) => x.heading === DONE_HEADING);
  return s ? itemsOf(s.content) : [];
}

/** Makes sure the section before an inserted heading ends with a blank line. */
function separate(sections: DiarySection[], index: number): void {
  const prev = sections[index - 1];
  if (prev && !prev.content.endsWith('\n\n')) {
    prev.content = prev.content.endsWith('\n') ? `${prev.content}\n` : `${prev.content}\n\n`;
  }
}

function mergeThoughts(sections: DiarySection[], generated: DiaryFile): DiarySection[] {
  const text = generatedText(generated);
  const run = runOf(sections, THOUGHTS_HEADING);
  if (!run) {
    if (text === '') return sections;
    const first = sections.findIndex((s) => s.heading.startsWith('## '));
    const index = first < 0 ? sections.length : first;
    const result = [...sections];
    const follows = index < result.length;
    result.splice(index, 0, { heading: THOUGHTS_HEADING, content: `\n\n${text}\n${follows ? '\n' : ''}` });
    separate(result, index);
    return result;
  }
  const { lead, tail, footer } = frame(runContent(sections, run));
  const content = text === '' ? `${lead || '\n'}${footer ? tail : tail.includes('\n') ? tail : '\n'}${footer}` : `${lead}${text}${tail || '\n'}${footer}`;
  return [...sections.slice(0, run[0]), { heading: THOUGHTS_HEADING, content }, ...sections.slice(run[1])];
}

function mergeDone(sections: DiarySection[], generated: DiaryFile): DiarySection[] {
  const items = generatedDone(generated);
  const run = runOf(sections, DONE_HEADING);
  if (!run) {
    if (items.length === 0) return sections;
    const thoughts = runOf(sections, THOUGHTS_HEADING);
    const index = thoughts ? thoughts[1] : sections.length;
    const follows = index < sections.length;
    const result = sections.map((s) => ({ ...s }));
    result.splice(index, 0, { heading: DONE_HEADING, content: `\n\n${items.map((i) => `- [x] ${i}`).join('\n')}\n${follows ? '\n' : ''}` });
    separate(result, index);
    return result;
  }
  const content = runContent(sections, run);
  const existing = itemsOf(content);
  if (JSON.stringify(existing) === JSON.stringify(items)) return sections;
  if (items.length === 0) return [...sections.slice(0, run[0]), ...sections.slice(run[1])];
  const { lead, body, tail, footer } = frame(content);
  const lastItem = body.split('\n').reverse().find((l) => DONE_ITEM.test(l.trim()));
  const prefix = lastItem && !/^-\s+\[[ xX]\]/.test(lastItem.trim()) ? '- ' : '- [x] ';
  const appended = existing.every((item, i) => items[i] === item);
  const newBody = appended && existing.length > 0
    ? `${body}\n${items.slice(existing.length).map((i) => `${prefix}${i}`).join('\n')}`
    : items.map((i) => `${prefix}${i}`).join('\n');
  return [...sections.slice(0, run[0]), { heading: DONE_HEADING, content: `${lead}${newBody}${tail || '\n'}${footer}` }, ...sections.slice(run[1])];
}

export function mergeDiaryFile(existing: DiaryFile, generated: DiaryFile, parts: DiaryExportPart[]): DiaryFile {
  const keys = parts.flatMap((p) => PART_KEYS[p] ?? []);
  let sections = existing.sections.map((s) => ({ ...s }));
  if (parts.includes('text')) sections = mergeThoughts(sections, generated);
  if (parts.includes('done')) sections = mergeDone(sections, generated);
  return { frontmatter: mergeFrontmatter(existing.frontmatter, generated.frontmatter, keys), sections };
}
