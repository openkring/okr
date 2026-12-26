// libs/content/pdf-template/util/src/lib/template-fields.util.ts
// Compares the text of a template with its form fields (spec 1.246). Shared by the template editor and the
// Cloud Functions, so Handlebars is never imported here: the caller passes `Handlebars.parse` in.
import type { Field, FieldType } from '@okr/shared-models';
import {
  EMPTY_PROGRAM, HELPER_NAMES, pathSegments, PAYEE, rootShape, SIGNATURES, STANDARD_OBJECTS, TemplateWalker,
  type HbsNode, type HbsPosition, type Shape, type TemplateFinding,
} from './template-walker.util';

export type { TemplateFinding };

/** The display types hold no value. Repeated from @okr/forms-util, which would pull its phone library in here. */
const DISPLAY_TYPES: readonly FieldType[] = ['label', 'paragraph', 'divider'];

/** The field types a template can use. */
export const TEMPLATE_FIELD_TYPES: readonly FieldType[] = [
  'text', 'number', 'date', 'time', 'checkbox', 'category', 'email', 'phone', 'iban', 'country',
  'person', 'org', 'resource',
  ...DISPLAY_TYPES,
];

// ──────────────────────────────────────────
// Names
// ──────────────────────────────────────────

/** Names that cannot be the key of a field: a standard value or a helper would win over the field. */
export const RESERVED_FIELD_KEYS: readonly string[] = [
  ...Object.keys(STANDARD_OBJECTS), SIGNATURES, PAYEE,
  ...HELPER_NAMES,
  'this', 'else', 'true', 'false', 'null', 'undefined', 'constructor', 'toString', 'valueOf',
];

/**
 * The standard values that can be printed as they are, e.g. 'recipient.name'. Without `signatures`, which needs
 * an `{{#each}}`, and without `payee`, whose parts are not described here.
 */
export function standardPlaceholders(): string[] {
  return Object.entries(STANDARD_OBJECTS).flatMap(([name, parts]) => parts.map((part) => `${name}.${part}`));
}

// ──────────────────────────────────────────
// Findings
// ──────────────────────────────────────────

export interface TemplateSource {
  html: string;
  partials?: Record<string, string>;
  fields?: Field[];
}

/** `Handlebars.parse`, passed in. */
export type HbsParse = (source: string) => unknown;

/** True for a finding that must be corrected before publishing; the others can be confirmed. */
export function isBlocking(f: TemplateFinding): boolean {
  return f.kind === 'unknown' || f.kind === 'raw' || f.kind === 'compile';
}

/** Compares text and fields. A template without fields is not checked. */
export function checkTemplateFields(source: TemplateSource, parse: HbsParse): TemplateFinding[] {
  const fields = source.fields ?? [];
  if (fields.length === 0) return [];

  const compileFindings: TemplateFinding[] = [];
  const html = tryParse(source.html, parse, compileFindings);
  const partials = new Map<string, HbsNode>();
  for (const [name, text] of Object.entries(source.partials ?? {})) {
    partials.set(name, tryParse(text, parse, compileFindings, name) ?? EMPTY_PROGRAM);
  }
  if (!html) return compileFindings;

  const inputs = fields.filter((f) => f.key && !DISPLAY_TYPES.includes(f.type));
  const root = rootShape(inputs.map((f) => [f.key, { kind: 'value' }]));
  const used = new Set<Shape>();
  const findings = new Map<string, TemplateFinding>();
  new TemplateWalker(root, {
    onMember: (_path, _index, shape) => used.add(shape),
    onFinding: (finding) => findings.set(JSON.stringify(finding), finding),
  }).walkTemplate(html, partials);

  const result = [...compileFindings, ...findings.values()];
  // What the blocked part would use is not known, so there is nothing to say about what is unused.
  if (result.some((f) => f.kind === 'compile')) return result;
  for (const { key } of inputs) {
    if (!used.has(root.members.get(key) as Shape)) result.push({ kind: 'unused', name: key });
  }
  if (!used.has(root.members.get(SIGNATURES) as Shape)) result.push({ kind: 'noSignatures' });
  return result;
}

/**
 * Renames the placeholders of a field. Plain text and other things of the same name (a part of a standard value,
 * a block parameter) stay. A partial is read as if it were called at the top level. Forms that the check blocks are
 * renamed as far as they are understood; text that does not compile is returned unchanged.
 */
export function renamePlaceholder(source: string, from: string, to: string, parse: HbsParse): string {
  const program = tryParse(source, parse, []);
  if (!program) return source;

  const renamed: Shape = { kind: 'value' };
  const lineStarts = [0, ...[...source.matchAll(/\r\n?|\n/g)].map((m) => m.index + m[0].length)];
  const offsetOf = (position: HbsPosition) => lineStarts[position.line - 1] + position.column;
  const offsets = new Set<number>();
  const collect = (start: number, end: number, index: number) => {
    const segment = pathSegments(source.slice(start, end))[index];
    const inner = segment?.text.indexOf(from) ?? -1;   // a segment can be written as [key] or "key"
    if (inner >= 0) offsets.add(start + segment.start + inner);
  };

  new TemplateWalker(rootShape([[from, renamed]]), {
    onMember: (path, index, shape, block) => {
      if (shape !== renamed || path.parts[index] !== from) return;
      const start = offsetOf(path.loc.start);
      const end = offsetOf(path.loc.end);
      collect(start, end, index);
      if (!block) return;
      // The closing tag repeats the path, but the syntax tree has no node for it.
      const blockEnd = offsetOf(block.loc.end);
      const closeStart = source.lastIndexOf('{{', blockEnd - 3);
      const closing = /^\{\{~?\/\s*([^}~]*?)\s*~?\}\}/.exec(source.slice(closeStart, blockEnd));
      if (closing?.[1] === source.slice(start, end)) {
        const closePath = closeStart + closing[0].indexOf(closing[1], closing[0].indexOf('/') + 1);
        collect(closePath, closePath + closing[1].length, index);
      }
    },
  }).walkTemplate(program, new Map());

  return [...offsets].sort((a, b) => b - a)
    .reduce((text, offset) => text.slice(0, offset) + to + text.slice(offset + from.length), source);
}

/** Inserts a text at the cursor, in place of a selection. A place behind the end of the text is its end. */
export function insertAt(text: string, start: number, end: number, insert: string): { text: string; caret: number } {
  const from = Math.min(Math.max(start, 0), text.length);
  const to = Math.min(Math.max(end, from), text.length);
  return { text: text.slice(0, from) + insert + text.slice(to), caret: from + insert.length };
}

function tryParse(source: string, parse: HbsParse, findings: TemplateFinding[], partial?: string): HbsNode | undefined {
  try {
    return parse(source) as HbsNode;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (partial !== undefined) {
      findings.push({ kind: 'compile', message: `${partial}: ${message}` });
      return undefined;
    }
    const line = Number((e as { lineNumber?: number }).lineNumber ?? /on line (\d+)/.exec(message)?.[1]);
    findings.push(line ? { kind: 'compile', message, line } : { kind: 'compile', message });
    return undefined;
  }
}
