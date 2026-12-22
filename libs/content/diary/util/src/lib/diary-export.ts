import { parseJassDiaryLine } from './diary-jass.util';
import { AvatarInfo, DiaryModel } from '@okr/shared-models';
import { convertDateFormatToString, DateFormat } from '@okr/shared-util-core';
import { diaryAvatarName, mainLocation } from './diary-avatar.util';
import { DiaryFile, DiaryFrontmatterEntry, DiarySection } from './diary-file';
import { hasDiaryWeather } from './diary-weather.util';

/**
 * Spec 1.34 Teilprojekt 4 — a DiaryModel as a NEW archive file. Every format rule below was measured on
 * the 2'477 archive files on 2026-12-21 (plan 2026-12-21-diary-export-plan.md, «Archive format»).
 * A file that already exists in the archive is patched with `mergeDiaryFile` instead, never replaced.
 */

/** Looks up the slugs the archive uses for an entry's people, places and trip. Injected so this stays pure. */
export interface DiaryExportContext {
  personSlug(a: AvatarInfo): string;
  locationSlug(a: AvatarInfo): string;
  /** the slug of a travel trip key `bka__travel__<slug>`; '' for an empty key */
  tripSlug(tripKey: string): string;
}

/** The frontmatter key order of the archive (5'200+ files follow it; `trip` before `people`). */
export const DIARY_FRONTMATTER_ORDER: readonly string[] = [
  'tags', 'date', 'status', 'title', 'location',
  'weather', 'weather_min', 'weather_max', 'weather_precip', 'sunrise', 'sunset',
  'trip', 'people', 'places', 'events',
];

export const THOUGHTS_HEADING = '## Persönliche Gedanken';
export const DONE_HEADING = '## Erledigt';

/**
 * WMO weather code → emoji. Copied from `WMO_EMOJI` in `.claude/skills/archive-diary/scripts/weather_cache.py`,
 * the table the archive was written with; keep the two in step.
 */
const WMO_EMOJI: Record<number, string> = {
  0: '☀️', 1: '🌤️', 2: '⛅', 3: '☁️',
  45: '🌫️', 48: '🌫️',
  51: '🌦️', 53: '🌦️', 55: '🌦️', 56: '🌧️', 57: '🌧️',
  61: '🌧️', 63: '🌧️', 65: '🌧️', 66: '🌧️', 67: '🌧️',
  71: '❄️', 73: '❄️', 75: '❄️', 77: '❄️',
  80: '🌦️', 81: '🌦️', 82: '⛈️',
  85: '🌨️', 86: '🌨️',
  95: '⛈️', 96: '⛈️', 99: '⛈️',
};

export function wmoEmoji(code: number): string {
  return WMO_EMOJI[code] ?? '🌡️';
}

const WEEKDAYS = ['so', 'mo', 'di', 'mi', 'do', 'fr', 'sa'];

/** The archive's day folder name: `20260820do` (store date + German weekday). */
export function diaryDayFolderName(date: string): string {
  const day = new Date(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));
  return `${date}${WEEKDAYS[day.getDay()]}`;
}

const UMLAUTS: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' };

function camelCase(title: string): string {
  const folded = [...title].map((c) => UMLAUTS[c] ?? c).join('').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return (folded.match(/[A-Za-z0-9]+/g) ?? []).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

/** The archive's file name: `20260820diaryToteFische.md`, `20260820diary.md` without a title. */
export function diaryFileName(model: Pick<DiaryModel, 'date' | 'title'>): string {
  return `${model.date}diary${camelCase(model.title ?? '')}.md`;
}

/** A scalar YAML would misread unquoted: a ': ' or ' #', a leading indicator character, surrounding blanks. */
/** A plain scalar YAML 1.1/1.2 reads as a boolean, null, number or date instead of a string. */
const YAML_TYPED = /^(?:true|false|yes|no|on|off|y|n|null|~|[-+]?(?:\d[\d_]*(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|[-+]?\.(?:inf|nan)|0x[0-9a-f]+|0o[0-7]+|\d{4}-\d{2}-\d{2}.*)$/i;

function needsQuotes(value: string): boolean {
  return /: | #|:$/.test(value) || /^[\s\-?:,[\]{}#&*!|>'"%@`]/.test(value) || /\s$/.test(value) || YAML_TYPED.test(value);
}

function quoted(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function scalar(value: string): string {
  return needsQuotes(value) ? ` ${quoted(value)}` : ` ${value}`;
}

/** A list item YAML would misread in a flow list: a comma or a bracket on top of what `needsQuotes` catches. */
function listItem(value: string): string {
  return needsQuotes(value) || /[,[\]{}]/.test(value) ? quoted(value) : value;
}

function inlineList(items: string[]): string {
  return ` [${items.map(listItem).join(', ')}]`;
}

function oneDecimal(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

function diaryTags(tags: string): string[] {
  const list = (tags ?? '').split(',').map((t) => t.trim()).filter((t) => t !== '' && t !== 'diary');
  return ['diary', ...list];
}

/** Every frontmatter entry the model produces, in canonical order; keys the entry lacks are absent. */
function frontmatterOf(model: DiaryModel, ctx: DiaryExportContext): DiaryFrontmatterEntry[] {
  const values: Record<string, string | undefined> = {};
  values['tags'] = diaryTags(model.tags).map((t) => `\n  - ${t}`).join('');
  values['date'] = ` ${convertDateFormatToString(model.date, DateFormat.StoreDate, DateFormat.IsoDate, false)}`;
  values['status'] = ` ${model.status}`;
  if (model.title) values['title'] = scalar(model.title);
  const main = mainLocation(model);
  if (main) values['location'] = scalar(diaryAvatarName(main));
  if (hasDiaryWeather(model.weather)) {
    const w = model.weather;
    values['weather'] = ` "${wmoEmoji(w.code)} ${Math.round(w.min)}–${Math.round(w.max)}°C, ${Math.round(w.precip)} mm"`;
    values['weather_min'] = ` ${oneDecimal(w.min)}`;
    values['weather_max'] = ` ${oneDecimal(w.max)}`;
    values['weather_precip'] = ` ${oneDecimal(w.precip)}`;
    values['sunrise'] = ` "${w.sunrise}"`;
    values['sunset'] = ` "${w.sunset}"`;
  }
  const trip = model.tripKey ? ctx.tripSlug(model.tripKey) : '';
  if (trip) values['trip'] = ` ${trip}`;
  values['people'] = inlineList((model.people ?? []).map((p) => ctx.personSlug(p)));
  const locations = model.locations ?? [];
  if (locations.length >= 2) values['places'] = inlineList(locations.map((l) => ctx.locationSlug(l)));
  // Jasstafel lines live in events[] for the app only — results and other people's names never go to Drive
  const events = (model.events ?? []).filter((e) => !parseJassDiaryLine(e));
  if (events.length > 0) values['events'] = inlineList(events);
  return DIARY_FRONTMATTER_ORDER.filter((key) => values[key] !== undefined).map((key) => ({ key, raw: values[key] as string }));
}

/** The body sections the app owns: the thoughts, then the done list when there is one. */
export function bodySectionsOf(model: DiaryModel): { thoughts: DiarySection; done: DiarySection | undefined } {
  // a level-2 heading would end the thoughts run and be duplicated by the next merge: demote it
  const text = (model.text ?? '').trim().replace(/^## /gm, '### ');
  const done = model.done ?? [];
  const thoughtsContent = text === '' ? '\n' : `\n\n${text}\n`;
  return {
    thoughts: { heading: THOUGHTS_HEADING, content: done.length > 0 ? `${thoughtsContent}\n` : thoughtsContent },
    done: done.length > 0 ? { heading: DONE_HEADING, content: `\n\n${done.map((d) => `- [x] ${d}`).join('\n')}\n` } : undefined,
  };
}

export function toDiaryFile(model: DiaryModel, ctx: DiaryExportContext): DiaryFile {
  const { thoughts, done } = bodySectionsOf(model);
  const sections: DiarySection[] = [{ heading: '', content: '\n' }, thoughts];
  if (done) sections.push(done);
  return { frontmatter: frontmatterOf(model, ctx), sections };
}

/** The frontmatter entries of a model (exported for `mergeDiaryFile`). */
export function diaryFrontmatterOf(model: DiaryModel, ctx: DiaryExportContext): DiaryFrontmatterEntry[] {
  return frontmatterOf(model, ctx);
}
