// libs/content/pdf-template/util/src/lib/template-fields.util.ts
// Compares the text of a template with its form fields (spec 1.246). Shared by the template editor and the
// Cloud Functions, so Handlebars is never imported here: the caller passes `Handlebars.parse` in.
import type { Field, FieldType } from '@okr/shared-models';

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

/** The standard values that are plain objects, with their parts. */
const STANDARD_OBJECTS: Record<string, readonly string[]> = {
  recipient: ['name', 'street', 'zipCity', 'country', 'isOrg'],
  contact:   ['name', 'firstName', 'lastName'],
  sender:    ['name', 'street', 'zipCity', 'country'],
  contract:  ['name', 'number', 'startDate', 'endDate'],
  document:  ['date', 'version'],
};
const SIGNATURES = 'signatures';
const SIGNATURE_PARTS = ['name', 'side', 'pattern'];
const PAYEE = 'payee';

/** Every helper a template can call; a spec in apps/functions compares it with the registered ones. */
const HELPER_NAMES: readonly string[] = [
  'formatMoney', 'formatDate', 'formatIban', 'formatReference', 'formatAmount', 'ifEquals', 'multiply', 'add', 'subtract', 'assetUrl',
  'if', 'unless', 'each', 'with', 'lookup', 'log', 'helperMissing', 'blockHelperMissing',
];

/** Helpers that never print their arguments: as a block they print its content, `assetUrl` prints a link of the server. */
const SAFE_HELPERS: readonly string[] = ['if', 'unless', 'ifEquals', 'each', 'with', 'assetUrl'];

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

/** `line` is set for the html only; a finding from a partial has none. */
export type TemplateFinding =
  | { kind: 'unknown' | 'raw' | 'unused'; name: string; line?: number }
  | { kind: 'compile'; message: string; line?: number }
  | { kind: 'noSignatures' };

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
    const program = tryParse(text, parse, compileFindings, name);
    if (program) partials.set(name, program);
  }
  if (!html) return compileFindings;

  const inputs = fields.filter((f) => f.key && !DISPLAY_TYPES.includes(f.type));
  const root = rootShape(inputs.map((f) => [f.key, f.type === 'checkbox' ? { kind: 'flag' } : { kind: 'value' }]));
  const used = new Set<Shape>();
  const findings = new Map<string, TemplateFinding>();
  new TemplateWalker(root, {
    onMember: (_path, _index, shape) => used.add(shape),
    onFinding: (finding) => findings.set(JSON.stringify(finding), finding),
  }).walkTemplate(html, partials);

  const result = [...compileFindings, ...findings.values()];
  // What a broken or missing partial uses is not known, so there is nothing to say about what is unused.
  if (result.some((f) => f.kind === 'compile')) return result;
  for (const { key } of inputs) {
    if (!used.has(root.members.get(key) as Shape)) result.push({ kind: 'unused', name: key });
  }
  if (!used.has(root.members.get(SIGNATURES) as Shape)) result.push({ kind: 'noSignatures' });
  return result;
}

/**
 * Renames the placeholders of a field. Plain text and other things of the same name (a part of a standard value,
 * a block parameter) stay. A partial is read as if it were called at the top level. Text that does not compile is
 * returned unchanged.
 */
export function renamePlaceholder(source: string, from: string, to: string, parse: HbsParse): string {
  const program = tryParse(source, parse, []);
  if (!program) return source;

  const renamed: Shape = { kind: 'flag' };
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

// ──────────────────────────────────────────
// Syntax tree
// ──────────────────────────────────────────

interface HbsPosition { line: number; column: number }

/** The parts of the Handlebars syntax tree that are read here; which ones are set depends on `type`. */
interface HbsNode {
  type: string;
  loc: { start: HbsPosition; end: HbsPosition };
  body?: HbsNode[];
  blockParams?: string[];
  path?: HbsNode;
  name?: HbsNode;
  params?: HbsNode[];
  hash?: { pairs: { key: string; value: HbsNode }[] };
  program?: HbsNode;
  inverse?: HbsNode;
  escaped?: boolean;
  data?: boolean;
  depth?: number;
  parts?: string[];
  original?: unknown;
}

interface HbsPath {
  parts: string[];
  original: string;
  depth: number;
  data: boolean;
  loc: HbsNode['loc'];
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

/** A node as a path. In the place of a name, Handlebars reads a literal such as `{{"key"}}` as a path too. */
function toPath(node: HbsNode): HbsPath {
  const original = String(node.original);
  return { parts: node.parts ?? [original], original, depth: node.depth ?? 0, data: node.data ?? false, loc: node.loc };
}

/** The written segments of a path, matching `parts` one to one: `../a.[b c]` gives `a` and `[b c]`. */
function pathSegments(text: string): { text: string; start: number }[] {
  return [...text.matchAll(/\[(?:\\\]|[^\]])*\]|"[^"]*"|'[^']*'|[^\s./@]+/g)]
    .filter((m) => m[0] !== 'this')
    .map((m) => ({ text: m[0], start: m.index }));
}

/** The names of all partials that are called in a tree. */
function calledPartials(node: unknown, names = new Set<string>()): Set<string> {
  if (typeof node !== 'object' || node === null) return names;
  const { type, name } = node as HbsNode;
  if ((type === 'PartialStatement' || type === 'PartialBlockStatement') && name) names.add(String(name.original));
  for (const child of Object.values(node)) calledPartials(child, names);
  return names;
}

// ──────────────────────────────────────────
// Shapes: what is known about the value at a place of the text
// ──────────────────────────────────────────

type ObjectShape = { kind: 'object'; members: Map<string, Shape> };
type Shape =
  | { kind: 'value' }                 // printable, has no parts
  | { kind: 'flag' }                  // a checkbox: `{{#x}}` is a condition and does not change the place
  | { kind: 'any' }                   // not known: accepts everything below it
  | { kind: 'list'; item: Shape }
  | ObjectShape;

const VALUE: Shape = { kind: 'value' };
const ANY: Shape = { kind: 'any' };

function objectShape(parts: readonly string[]): ObjectShape {
  return { kind: 'object', members: new Map(parts.map((part) => [part, VALUE])) };
}

function rootShape(fields: [string, Shape][]): ObjectShape {
  return {
    kind: 'object',
    members: new Map<string, Shape>([
      ...fields,
      ...Object.entries(STANDARD_OBJECTS).map(([name, parts]): [string, Shape] => [name, objectShape(parts)]),
      [SIGNATURES, { kind: 'list', item: objectShape(SIGNATURE_PARTS) }],
      [PAYEE, { kind: 'any' }],
    ]),
  };
}

function memberOf(shape: Shape, name: string): Shape | undefined {
  switch (shape.kind) {
    case 'any':    return ANY;
    case 'object': return shape.members.get(name);
    case 'list':   return /^\d+$/.test(name) ? shape.item : name === 'length' ? VALUE : undefined;
    default:       return undefined;
  }
}

/** The shape inside `{{#each shape}}`. */
function itemOf(shape: Shape): Shape {
  switch (shape.kind) {
    case 'list':   return shape.item;
    case 'object': return [...shape.members.values()].every((m) => m.kind === 'value') ? VALUE : ANY;
    case 'any':    return ANY;
    default:       return VALUE;
  }
}

// ──────────────────────────────────────────
// Walker
// ──────────────────────────────────────────

interface Scope {
  /** the places from the outermost to the current one; `../` goes back in it */
  stack: Shape[];
  blockParams: Map<string, Shape>;
  partials: Map<string, PartialDefinition>;
  /** findings carry a line */
  inHtml: boolean;
}

interface PartialDefinition {
  program: HbsNode;
  /** An inline partial sees the place where it is written; a partial of the version sees nothing around it. */
  scope?: Scope;
}

/** A partial with the place to check it in when nobody calls it. */
interface UncalledPartial {
  name: string;
  definition: PartialDefinition;
  context: Shape;
  caller: Scope;
}

interface WalkerEvents {
  /** `path.parts[index]` was found as a member with this shape; `block` when the path names a block. */
  onMember: (path: HbsPath, index: number, shape: Shape, block?: HbsNode) => void;
  onFinding?: (finding: TemplateFinding) => void;
}

const DATA_VARIABLES = ['index', 'key', 'first', 'last', 'level'];

/** Walks through a template the way Handlebars runs it, and looks up every path in the shape of its place. */
class TemplateWalker {
  private readonly visited = new Map<HbsNode, Set<Shape>>();
  private readonly active = new Set<HbsNode>();
  private readonly inlinePartials: UncalledPartial[] = [];

  constructor(private readonly root: Shape, private readonly events: WalkerEvents) {}

  public walkTemplate(html: HbsNode, partials: Map<string, HbsNode>): void {
    const definitions = new Map([...partials].map(([name, program]): [string, PartialDefinition] => [name, { program }]));
    const scope: Scope = { stack: [this.root], blockParams: new Map(), partials: definitions, inHtml: true };
    this.walkProgram(html, scope);

    // Partials nobody calls are checked too: those of the version at the top level, inline ones where they are
    // written. First those that no call names at all, as they may call others; then what is left.
    const called = calledPartials([html, ...partials.values()]);
    const ofVersion = [...definitions].map(([name, definition]): UncalledPartial => ({ name, definition, context: this.root, caller: scope }));
    const next = () => {
      const left = [...ofVersion, ...this.inlinePartials].filter(({ definition }) => !this.visited.has(definition.program));
      return left.find(({ name }) => !called.has(name)) ?? left[0];
    };
    for (let partial = next(); partial; partial = next()) {
      this.walkPartial(partial.definition, partial.context, false, partial.caller);
    }
  }

  private walkProgram(program: HbsNode | undefined, scope: Scope): void {
    if (!program) return;
    const inner = this.withInlinePartials(program, scope);
    for (const statement of program.body ?? []) this.walkStatement(statement, inner);
  }

  private walkStatement(node: HbsNode, scope: Scope): void {
    switch (node.type) {
      case 'MustacheStatement':     return this.walkMustache(node, scope);
      case 'BlockStatement':        return this.walkBlock(node, scope);
      case 'PartialStatement':
      case 'PartialBlockStatement': return this.walkPartialCall(node, scope);
    }
  }

  private walkMustache(node: HbsNode, scope: Scope): void {
    const path = toPath(node.path as HbsNode);
    let printed: HbsPath[];
    if (this.isCall(node, path, scope)) printed = this.walkCall(node, path, scope);
    else printed = this.lookUp(path, scope) ? [path] : [];

    const isAssetUrl = this.isHelper(path, scope) && path.parts[0] === 'assetUrl';
    if (node.escaped === false && !isAssetUrl) this.reportRaw(printed, scope);
  }

  private walkBlock(node: HbsNode, scope: Scope): void {
    const path = toPath(node.path as HbsNode);
    let shape: Shape | undefined;
    let isList = false;
    let changesPlace = false;

    if (!this.isCall(node, path, scope)) {
      // `{{#x}}` without a helper: a list is repeated, a checkbox is a condition, any other value becomes the place.
      shape = this.lookUp(path, scope, node);
      isList = shape?.kind === 'list';
      changesPlace = shape !== undefined && shape.kind !== 'flag';
    } else if (this.isHelper(path, scope) && (path.original === 'each' || path.original === 'with')) {
      const [argument, ...others] = node.params ?? [];
      shape = argument ? this.shapeOf(argument, scope) : ANY;
      others.forEach((other) => this.shapeOf(other, scope));
      isList = path.original === 'each';
      // Handlebars adds no level for `{{#with this}}`.
      changesPlace = isList || !(argument?.type === 'PathExpression' && isThis(toPath(argument)));
    } else {
      const values = this.walkCall(node, path, scope);
      // Handlebars does not escape what a block helper returns.
      if (this.isHelper(path, scope) && !SAFE_HELPERS.includes(path.parts[0])) this.reportRaw(values, scope);
    }

    const place = isList ? itemOf(shape ?? ANY) : shape ?? ANY;
    this.walkProgram(node.program, {
      ...scope,
      stack: changesPlace ? [...scope.stack, place] : scope.stack,
      blockParams: withBlockParams(scope.blockParams, node.program?.blockParams, shape ? [place, VALUE] : []),
    });
    this.walkProgram(node.inverse, {
      ...scope,
      blockParams: withBlockParams(scope.blockParams, node.inverse?.blockParams, []),
    });
  }

  private walkPartialCall(node: HbsNode, scope: Scope): void {
    const [argument] = node.params ?? [];
    const pairs = node.hash?.pairs ?? [];
    let context = argument ? this.shapeOf(argument, scope) : currentPlace(scope);
    const values = pairs.map(({ key, value }): [string, Shape] => [key, this.shapeOf(value, scope)]);
    if (values.length > 0 && context.kind !== 'any') {
      context = { kind: 'object', members: new Map([...(context.kind === 'object' ? context.members : []), ...values]) };
    }

    const inner = node.program ? this.withInlinePartials(node.program, scope) : scope;
    if (node.name?.type === 'SubExpression') {
      this.shapeOf(node.name, scope);
      // The name is only known when the document is made, so what would be printed cannot be checked.
      this.reportPartial('The name of a partial must be written out, it cannot come from a helper', node, scope);
    } else {
      const definition = inner.partials.get(String(node.name?.original));
      if (definition) this.walkPartial(definition, context, pairs.length > 0, inner);
      // Handlebars throws on a missing partial, except for a partial block, which prints its own content.
      else if (!node.program && !node.name?.data) {
        this.reportPartial(`The partial ${node.name?.original} could not be found`, node, scope);
      }
    }
    this.walkProgram(node.program, scope);
  }

  /** Each partial is walked once per shape. A call with own values makes a new shape, so it must not repeat itself. */
  private walkPartial(definition: PartialDefinition, context: Shape, hasOwnValues: boolean, caller: Scope): void {
    const { program, scope } = definition;
    const shapes = this.visited.get(program) ?? new Set<Shape>();
    if (shapes.has(context) || (hasOwnValues && this.active.has(program))) return;
    this.visited.set(program, shapes.add(context));

    const wasActive = this.active.has(program);
    this.active.add(program);
    const outer = scope?.stack ?? [];
    this.walkProgram(program, {
      stack: outer[outer.length - 1] === context ? outer : [...outer, context],
      blockParams: scope?.blockParams ?? new Map(),
      partials: caller.partials,
      inHtml: scope?.inHtml ?? false,
    });
    if (!wasActive) this.active.delete(program);
  }

  /** The scope with the partials that the program itself defines (`{{#*inline "name"}}`). */
  private withInlinePartials(program: HbsNode, scope: Scope): Scope {
    const inline = (program.body ?? []).filter((n) => n.type === 'DecoratorBlock' && n.path?.original === 'inline' && n.program);
    if (inline.length === 0) return scope;
    const partials = new Map(scope.partials);
    const inner = { ...scope, partials };
    for (const node of inline) {
      const name = String(node.params?.[0]?.original);
      const definition = { program: node.program as HbsNode, scope };
      partials.set(name, definition);
      this.inlinePartials.push({ name, definition, context: currentPlace(scope), caller: inner });
    }
    return inner;
  }

  /** Checks the arguments of a helper and returns the values among them. */
  private walkCall(node: HbsNode, path: HbsPath, scope: Scope): HbsPath[] {
    if (!this.isHelper(path, scope)) this.report('unknown', path, scope);
    const values: HbsPath[] = [];
    for (const argument of [...(node.params ?? []), ...(node.hash?.pairs ?? []).map((pair) => pair.value)]) {
      if (argument.type === 'SubExpression') {
        values.push(...this.walkCall(argument, toPath(argument.path as HbsNode), scope));
      } else if (argument.type === 'PathExpression') {
        const value = toPath(argument);
        if (this.lookUp(value, scope)) values.push(value);
      }
    }
    return values;
  }

  private shapeOf(expression: HbsNode, scope: Scope): Shape {
    if (expression.type === 'PathExpression') return this.lookUp(toPath(expression), scope) ?? ANY;
    if (expression.type !== 'SubExpression') return VALUE;
    this.walkCall(expression, toPath(expression.path as HbsNode), scope);
    return ANY;
  }

  /** True when Handlebars calls the name instead of looking it up in the data. */
  private isCall(node: HbsNode, path: HbsPath, scope: Scope): boolean {
    if (isSimple(path) && scope.blockParams.has(path.parts[0])) return false;
    return this.isHelper(path, scope) || !!node.params?.length || !!node.hash;
  }

  private isHelper(path: HbsPath, scope: Scope): boolean {
    return isSimple(path) && !scope.blockParams.has(path.parts[0]) && HELPER_NAMES.includes(path.parts[0]);
  }

  /** The shape of a path; reports it and returns undefined when there is no such value. */
  private lookUp(path: HbsPath, scope: Scope, block?: HbsNode): Shape | undefined {
    let index = 0;
    let shape: Shape | undefined;
    if (path.data) {
      index = 1;
      shape = path.parts[0] === 'root' ? this.root : DATA_VARIABLES.includes(path.parts[0]) ? VALUE : undefined;
    } else if (!isScoped(path) && path.depth === 0 && scope.blockParams.has(path.parts[0])) {
      index = 1;
      shape = scope.blockParams.get(path.parts[0]);
    } else {
      shape = scope.stack[scope.stack.length - 1 - path.depth];
    }
    for (; shape && index < path.parts.length; index++) {
      shape = memberOf(shape, path.parts[index]);
      if (shape) this.events.onMember(path, index, shape, block);
    }
    if (!shape) this.report('unknown', path, scope);
    return shape;
  }

  /** Loop variables such as `@index` are never a value of the data. */
  private reportRaw(values: HbsPath[], scope: Scope): void {
    for (const value of values) {
      if (!value.data || value.parts[0] === 'root') this.report('raw', value, scope);
    }
  }

  private reportPartial(message: string, node: HbsNode, scope: Scope): void {
    const finding: TemplateFinding = { kind: 'compile', message };
    if (scope.inHtml) finding.line = node.loc.start.line;
    this.events.onFinding?.(finding);
  }

  private report(kind: 'unknown' | 'raw', path: HbsPath, scope: Scope): void {
    const finding: TemplateFinding = { kind, name: path.original };
    if (scope.inHtml) finding.line = path.loc.start.line;
    this.events.onFinding?.(finding);
  }
}

function currentPlace(scope: Scope): Shape {
  return scope.stack[scope.stack.length - 1];
}

/** `this.x`, `./x` and `../x` always mean the data, never a helper or a block parameter. */
function isScoped(path: HbsPath): boolean {
  return /^\.|^this\b/.test(path.original);
}

function isSimple(path: HbsPath): boolean {
  return path.parts.length === 1 && path.depth === 0 && !path.data && !isScoped(path);
}

function isThis(path: HbsPath): boolean {
  return path.parts.length === 0 && path.depth === 0 && !path.data;
}

function withBlockParams(outer: Map<string, Shape>, names: string[] | undefined, shapes: Shape[]): Map<string, Shape> {
  if (!names?.length) return outer;
  return new Map([...outer, ...names.map((name, i): [string, Shape] => [name, shapes[i] ?? ANY])]);
}
