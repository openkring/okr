import {
  isSameValue, TIMELINE_SECTION_SHAPE, type SectionModel, type TimelineConfig, type TimelineEntryBlock, type TimelineEventOverride, type TimelineSection,
} from '@okr/shared-models';

import { prepareTimelineForSave, withTimelineDefaults } from './timeline-config.util';

/**
 * The rules of the Zeitstrahl block editor (spec 1.211 §7), without Angular and Ionic: when it opens, opening, comparing and the typing
 * steps of a timeline section. Nothing is mutated.
 */

/** A step of the Zeitstrahl editor's history: the section and the item selected in the canvas (an entry id or an event key). */
export interface TimelineEditorState { section: TimelineSection; selectedKey?: string }

/** Whether a section is edited in the Zeitstrahl block editor: a timeline section, editable, with the gate open. Otherwise today's form opens. */
export function usesTimelineEditor(section: SectionModel, readOnly: boolean, gateOpen: boolean): boolean {
  return section.type === 'timeline' && !readOnly && gateOpen;
}

// ------------------------------------------------------- opening -------------------------------------------------------

/** Fields the suite requires, with what their absence means to readers ('' is no role). */
const FIELD_DEFAULTS = {
  name: '', title: '', subTitle: '', index: '', notes: '', tags: '', roleNeeded: '', isArchived: false, color: TIMELINE_SECTION_SHAPE.color,
} as const;

/**
 * The section as the editor starts with it: what a read lacks (reads apply no model defaults) is filled in, every config field with the
 * look of an existing section (`withTimelineDefaults`); a stored value is never changed.
 */
export function openTimelineSection(section: TimelineSection): TimelineSection {
  const stored = section as unknown as Record<string, unknown>;
  const missing = Object.entries(FIELD_DEFAULTS).filter(([key]) => stored[key] === undefined || stored[key] === null);
  const props = typeof section.properties === 'object' && section.properties !== null ? section.properties : undefined;
  return { ...section, ...Object.fromEntries(missing), properties: withTimelineDefaults(props) } as TimelineSection;
}

// ------------------------------------------------------- comparing -------------------------------------------------------

/** The top-level fields that are compared: what the editor can change. `index`, `okey` and `tenants` do not count. */
export const TIMELINE_COMPARED_FIELDS = [
  'type', 'state', 'name', 'title', 'subTitle', 'intro', 'introPosition', 'color', 'colSize', 'roleNeeded', 'isArchived', 'content', 'notes', 'tags',
] as const;

/** Absent, undefined, null, '' and [] are one value at field level. */
function normalisedField(value: unknown): unknown {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0) ? undefined : value;
}

/** Every event key the overrides of a config refer to: comparing with all of them drops nothing as stale. */
function overrideKeys(config: Partial<TimelineConfig> | undefined): string[] {
  return (Array.isArray(config?.eventOverrides) ? config.eventOverrides : []).map((o) => o?.eventKey).filter((key): key is string => typeof key === 'string');
}

/**
 * Whether the editor's section differs from the one as opened. The configs are compared as they would be saved (`prepareTimelineForSave`
 * with the same event keys for both), so that an untouched legacy section is unchanged; a hide and a show again is no change either.
 */
export function isTimelineSectionChanged(opened: TimelineSection, now: TimelineSection): boolean {
  if (opened === now) return false;
  const [left, right] = [opened as unknown as Record<string, unknown>, now as unknown as Record<string, unknown>];
  const sameFields = TIMELINE_COMPARED_FIELDS.every((key) => isSameValue(normalisedField(left[key]), normalisedField(right[key])));
  if (!sameFields) return true;
  const keys = [...new Set([...overrideKeys(opened.properties), ...overrideKeys(now.properties)])];
  return !isSameValue(prepareTimelineForSave(opened.properties, keys), prepareTimelineForSave(now.properties, keys));
}

// ------------------------------------------------------- typing -------------------------------------------------------

function changedKeys(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => a[key] !== b[key] && !isSameValue(a[key], b[key]));
}

const isText = (value: unknown): boolean => value === undefined || typeof value === 'string';

/** The entry fields that are typed into; the date and the image are picked. */
const ENTRY_TEXTS: readonly string[] = ['title', 'subtitle', 'text', 'imageAlt', 'link'];

/**
 * The history tag of a change that is typing in one text field, so that a run of typing in it is one step (`record`): `section:<field>`,
 * `entry:<id>:<field>` or `link:<event key>`. undefined for any other change.
 */
export function timelineTypingTag(before: TimelineSection, after: TimelineSection): string | undefined {
  const [left, right] = [before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>];
  const top = changedKeys(left, right);
  if (top.length !== 1) return undefined;
  const [field] = top;
  if (field !== 'properties') return isText(left[field]) && isText(right[field]) ? `section:${field}` : undefined;

  const [was, is] = [before.properties as unknown as Record<string, unknown>, after.properties as unknown as Record<string, unknown>];
  const props = changedKeys(was, is);
  if (props.length !== 1) return undefined;
  if (props[0] === 'entries') return entryTag(before.properties.entries ?? [], after.properties.entries ?? []);
  if (props[0] === 'eventOverrides') return overrideTag(before.properties.eventOverrides ?? [], after.properties.eventOverrides ?? []);
  return undefined;
}

function entryTag(before: TimelineEntryBlock[], after: TimelineEntryBlock[]): string | undefined {
  if (before.length !== after.length) return undefined;
  const changed = after.map((entry, i) => ({ entry, i })).filter(({ entry, i }) => entry !== before[i] && !isSameValue(entry, before[i]));
  if (changed.length !== 1) return undefined;
  const { entry, i } = changed[0];
  const fields = changedKeys(before[i] as unknown as Record<string, unknown>, entry as unknown as Record<string, unknown>);
  return entry.id === before[i].id && fields.length === 1 && ENTRY_TEXTS.includes(fields[0]) ? `entry:${entry.id}:${fields[0]}` : undefined;
}

/** Only the link of one event changed (its row may be new): a missing row is not hidden and not linked. */
function overrideTag(before: TimelineEventOverride[], after: TimelineEventOverride[]): string | undefined {
  const [was, is] = [new Map(before.map((o) => [o.eventKey, o])), new Map(after.map((o) => [o.eventKey, o]))];
  const changed = [...new Set([...was.keys(), ...is.keys()])].filter((key) => !isSameValue(was.get(key), is.get(key)));
  if (changed.length !== 1) return undefined;
  const [key] = changed;
  const [a, b] = [was.get(key), is.get(key)];
  return (a?.hidden ?? false) === (b?.hidden ?? false) && (a?.link ?? '') !== (b?.link ?? '') ? `link:${key}` : undefined;
}

/**
 * The properties the Zeitstrahl editor writes (spec 1.211 §7.5). Overrides of events that are gone are dropped, except when the calendar
 * read as empty while its key is the stored one: that may be a failed read, so the stored overrides are kept as they are, and the rest
 * of the section is saved. A calendar chosen anew that has no events drops them.
 * @param now the edited section
 * @param stored the section as it is stored (the editor's baseline)
 * @param eventKeys the keys of the events the calendar read
 */
export function timelinePropertiesToSave(now: TimelineSection, stored: TimelineSection, eventKeys: readonly string[]): TimelineConfig {
  const prepared = prepareTimelineForSave(now.properties, eventKeys);
  const suspectRead = prepared.source === 'calendar' && eventKeys.length === 0 && (now.name ?? '') === (stored.name ?? '');
  return suspectRead ? { ...prepared, eventOverrides: [...(stored.properties?.eventOverrides ?? [])] } : prepared;
}
