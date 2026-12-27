// libs/content/pdf-template/util/src/lib/template-walker.util.ts
// Reads the Handlebars syntax tree of a template for template-fields.util.ts (spec 1.246). Not exported from the lib.
// Only a small part of Handlebars is allowed; every other construct is a blocking finding. So the walker need not
// know what those would print.

/** `line` is set for the html only; a finding from a partial has none. */
export type TemplateFinding =
  | { kind: 'unknown' | 'raw' | 'unused'; name: string; line?: number }
  | { kind: 'compile'; message: string; line?: number }
  | { kind: 'noSignatures' };

// ──────────────────────────────────────────
// Names
// ──────────────────────────────────────────

/** The standard values that are plain objects, with their parts. */
export const STANDARD_OBJECTS: Record<string, readonly string[]> = {
  recipient: ['name', 'street', 'zipCity', 'country', 'isOrg'],
  contact:   ['name', 'firstName', 'lastName'],
  sender:    ['name', 'street', 'zipCity', 'country'],
  contract:  ['name', 'number', 'startDate', 'endDate'],
  document:  ['date', 'version'],
};
export const SIGNATURES = 'signatures';
const SIGNATURE_PARTS = ['name', 'side', 'pattern'];
export const PAYEE = 'payee';

interface HelperUse {
  use: 'inline' | 'block';
  /** The exact number of arguments: no helper has optional ones. */
  args: number;
  /** how many names `as |…|` can give */
  blockParams?: number;
}

/** The helpers a template can use. A spec in apps/functions compares them with the registered ones. */
const HELPERS = new Map<string, HelperUse>([
  ['formatIban',      { use: 'inline', args: 1 }],
  ['formatReference', { use: 'inline', args: 1 }],
  ['formatAmount',    { use: 'inline', args: 1 }],
  ['formatLines',     { use: 'inline', args: 1 }],
  ['multiply',        { use: 'inline', args: 2 }],
  ['add',             { use: 'inline', args: 2 }],
  ['subtract',        { use: 'inline', args: 2 }],
  ['assetUrl',        { use: 'inline', args: 1 }],
  ['if',              { use: 'block',  args: 1 }],
  ['unless',          { use: 'block',  args: 1 }],
  ['ifEquals',        { use: 'block',  args: 2 }],
  ['each',            { use: 'block',  args: 1, blockParams: 2 }],
  ['with',            { use: 'block',  args: 1, blockParams: 1 }],
]);

/** Helpers for templates without fields. Here the values are ready to print, and these would print them wrong. */
const MISLEADING_HELPERS = new Map<string, string>([
  // reads 01.02.2027 as the 2nd of January
  ['formatDate',  'The helper formatDate is not needed: the date is already formatted'],
  // expects cents
  ['formatMoney', 'The helper formatMoney would divide the amount by 100: use formatAmount instead'],
]);

/** Every registered helper, including those a template must not use. */
export const HELPER_NAMES: readonly string[] = [
  ...HELPERS.keys(), ...MISLEADING_HELPERS.keys(), 'lookup', 'log', 'helperMissing', 'blockHelperMissing',
];

const DATA_VARIABLES = ['index', 'key', 'first', 'last'];

// ──────────────────────────────────────────
// Syntax tree
// ──────────────────────────────────────────

export interface HbsPosition { line: number; column: number }

/** The parts of the Handlebars syntax tree that are read here; which ones are set depends on `type`. */
export interface HbsNode {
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

export interface HbsPath {
  parts: string[];
  original: string;
  depth: number;
  data: boolean;
  loc: HbsNode['loc'];
}

/** Stands for a partial that does not compile. */
export const EMPTY_PROGRAM: HbsNode = { type: 'Program', loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } } };

/** A node as a path. In the place of a name, Handlebars reads a literal such as `{{"key"}}` as a path too. */
function toPath(node: HbsNode | undefined): HbsPath {
  const { original: written, parts, depth, data, loc } = node as HbsNode;
  const original = String(written);
  return { parts: parts ?? [original], original, depth: depth ?? 0, data: data ?? false, loc };
}

/** The written segments of a path, matching `parts` one to one: `../a.[b c]` gives `a` and `[b c]`. */
export function pathSegments(text: string): { text: string; start: number }[] {
  return [...text.matchAll(/\[(?:\\\]|[^\]])*\]|"[^"]*"|'[^']*'|[^\s./@]+/g)]
    .filter((m) => m[0] !== 'this')
    .map((m) => ({ text: m[0], start: m.index }));
}

/** True for a plain name. `this.x`, `./x` and `../x` always mean the data, never a helper or a block parameter. */
function isSimple(path: HbsPath): boolean {
  return path.parts.length === 1 && path.depth === 0 && !path.data && !/^\.|^this\b/.test(path.original);
}

/** The names of all partials that are called in a tree. */
function calledPartials(node: unknown, names = new Set<string>()): Set<string> {
  if (typeof node !== 'object' || node === null) return names;
  const { type, name } = node as HbsNode;
  if (type === 'PartialStatement' && name) names.add(String(name.original));
  for (const child of Object.values(node)) calledPartials(child, names);
  return names;
}

// ──────────────────────────────────────────
// Shapes: what is known about the value at a place of the text
// ──────────────────────────────────────────

/** `open`: the parts are not described here, so every name is accepted. */
type ObjectShape = { kind: 'object'; members: Map<string, Shape>; open?: boolean };
export type Shape =
  | { kind: 'value' }                 // printable, has no parts
  | { kind: 'any' }                   // not known: accepts everything below it
  | { kind: 'list'; item: Shape }
  | ObjectShape;

const VALUE: Shape = { kind: 'value' };
const ANY: Shape = { kind: 'any' };

function objectShape(parts: readonly string[]): ObjectShape {
  return { kind: 'object', members: new Map(parts.map((part) => [part, VALUE])) };
}

/** The top level of a template: its fields and the standard values. */
export function rootShape(fields: [string, Shape][]): ObjectShape {
  return {
    kind: 'object',
    members: new Map<string, Shape>([
      ...fields,
      ...Object.entries(STANDARD_OBJECTS).map(([name, parts]): [string, Shape] => [name, objectShape(parts)]),
      [SIGNATURES, { kind: 'list', item: objectShape(SIGNATURE_PARTS) }],
      [PAYEE, { ...objectShape([]), open: true }],
    ]),
  };
}

function memberOf(shape: Shape, name: string): Shape | undefined {
  switch (shape.kind) {
    case 'any':    return ANY;
    case 'object': return shape.open ? ANY : shape.members.get(name);
    case 'list':   return /^\d+$/.test(name) ? shape.item : name === 'length' ? VALUE : undefined;
    default:       return undefined;
  }
}

/** The shape inside `{{#each shape}}`. */
function itemOf(shape: Shape): Shape {
  switch (shape.kind) {
    case 'list':   return shape.item;
    case 'object': return !shape.open && [...shape.members.values()].every((m) => m.kind === 'value') ? VALUE : ANY;
    default:       return shape;
  }
}

/** True for a value that would print as `[object Object]`. */
function hasParts(shape: Shape | undefined): boolean {
  return shape?.kind === 'object' || shape?.kind === 'list';
}

// ──────────────────────────────────────────
// Walker
// ──────────────────────────────────────────

interface Scope {
  /** the places from the outermost to the current one; `../` goes back in it */
  stack: Shape[];
  blockParams: Map<string, Shape>;
  /** findings carry a line */
  inHtml: boolean;
  /** inside a blocked construct, where nothing more is reported */
  quiet: boolean;
}

/** `path` is set for a value that was found. */
interface Argument { shape: Shape; path?: HbsPath }

interface WalkerEvents {
  /** `path.parts[index]` was found as a member with this shape; `block` when the path names a block. */
  onMember: (path: HbsPath, index: number, shape: Shape, block?: HbsNode) => void;
  onFinding?: (finding: TemplateFinding) => void;
}

/** Walks through a template and looks up every path in the shape of its place. */
export class TemplateWalker {
  private partials = new Map<string, HbsNode>();
  private readonly visited = new Map<HbsNode, Set<Shape>>();

  constructor(private readonly root: Shape, private readonly events: WalkerEvents) {}

  public walkTemplate(html: HbsNode, partials: Map<string, HbsNode>): void {
    this.partials = partials;
    this.walkProgram(html, { stack: [this.root], blockParams: new Map(), inHtml: true, quiet: false });

    const called = calledPartials([html, ...partials.values()]);
    for (const [name, program] of partials) {
      if (!called.has(name)) this.walkPartial(program, this.root);   // nobody calls it: checked at the top level
      if (this.reaches(name, name)) this.events.onFinding?.({ kind: 'compile', message: `The partial ${name} calls itself` });
    }
  }

  private reaches(from: string, to: string, seen = new Set<string>()): boolean {
    for (const name of calledPartials(this.partials.get(from))) {
      if (name === to) return true;
      if (!seen.has(name) && this.reaches(name, to, seen.add(name))) return true;
    }
    return false;
  }

  /** Each partial is walked once per shape. It does not see what is around its call, only `@root`. */
  private walkPartial(program: HbsNode, context: Shape): void {
    const shapes = this.visited.get(program) ?? new Set<Shape>();
    if (shapes.has(context)) return;
    this.visited.set(program, shapes.add(context));
    this.walkProgram(program, { stack: [context], blockParams: new Map(), inHtml: false, quiet: false });
  }

  private walkProgram(program: HbsNode | undefined, scope: Scope): void {
    for (const statement of program?.body ?? []) this.walkStatement(statement, scope);
  }

  private walkStatement(node: HbsNode, scope: Scope): void {
    switch (node.type) {
      case 'MustacheStatement':     return this.walkMustache(node, scope);
      case 'BlockStatement':        return this.walkBlock(node, scope);
      case 'PartialStatement':      return this.walkPartialCall(node, scope);
      case 'PartialBlockStatement': return this.walkBlocked(`The partial block ${node.name?.original ?? ''} is not supported`, node, scope);
      case 'Decorator':
      case 'DecoratorBlock':        return this.walkBlocked(`The decorator ${node.path?.original} is not supported`, node, scope);
    }
  }

  /** A construct that is not supported: its content is only walked for `onMember`. */
  private walkBlocked(message: string, node: HbsNode, scope: Scope): void {
    const inner = this.block(message, node, scope);
    this.readArguments(node, inner);
    this.walkProgram(node.program, inner);
  }

  private walkMustache(node: HbsNode, scope: Scope): void {
    const path = toPath(node.path);
    let printed: HbsPath[] = [];
    if (this.isCall(node, path, scope)) {
      printed = this.walkInlineCall(node, scope);
      if (path.original === 'assetUrl') return;   // prints a link of the server, never its argument
    } else {
      const shape = this.lookUp(path, scope);
      if (hasParts(shape)) this.blockWhole(path, scope);
      else if (shape) printed = [path];
    }
    if (node.escaped !== false) return;
    for (const value of printed) {
      if (!value.data || value.parts[0] === 'root') this.report({ kind: 'raw', name: value.original }, value, scope);
    }
  }

  /** Checks an inline helper and returns the values it prints. */
  private walkInlineCall(node: HbsNode, scope: Scope): HbsPath[] {
    const problem = this.callProblem(node, 'inline', scope);
    const inner = problem ? this.block(problem, node, scope) : scope;
    const printed: HbsPath[] = [];
    for (const param of node.params ?? []) {
      if (param.type === 'SubExpression') {
        printed.push(...this.walkInlineCall(param, inner));
        continue;
      }
      const { shape, path } = this.readArgument(param, inner);
      if (path && hasParts(shape)) this.blockWhole(path, inner);
      else if (path) printed.push(path);
    }
    this.readNamedValues(node, inner);
    return problem ? [] : printed;
  }

  private walkBlock(node: HbsNode, scope: Scope): void {
    const path = toPath(node.path);
    const isValue = !this.isCall(node, path, scope);
    const problem = isValue ? `The block ${path.original} is not supported, only a helper can open a block` : this.callProblem(node, 'block', scope);
    const inner = problem ? this.block(problem, node, scope) : scope;

    let place: Shape | undefined;
    let blockParams: Shape[] = [];
    if (isValue) {
      const shape = this.lookUp(path, inner, node);
      if (shape && hasParts(shape)) place = shape.kind === 'list' ? itemOf(shape) : shape;
    } else {
      const [argument = { shape: ANY }] = this.readArguments(node, inner);
      if (path.original === 'each') {
        place = itemOf(argument.shape);
        blockParams = [place, VALUE];
      } else if (path.original === 'with') {
        blockParams = [argument.shape];
        // Handlebars adds no level for `{{#with this}}`.
        const isThis = argument.path?.parts.length === 0 && argument.path.depth === 0;
        if (!isThis) place = argument.shape;
      }
    }

    const names = node.program?.blockParams ?? [];
    this.walkProgram(node.program, {
      ...inner,
      stack: place ? [...scope.stack, place] : scope.stack,
      blockParams: new Map([...scope.blockParams, ...names.map((name, i): [string, Shape] => [name, blockParams[i] ?? ANY])]),
    });
    this.walkProgram(node.inverse, inner);
  }

  private walkPartialCall(node: HbsNode, scope: Scope): void {
    const name = String(node.name?.original);
    const program = this.partials.get(name);
    let problem: string | undefined;
    if (node.name?.type === 'SubExpression') problem = 'The name of a partial must be written out, it cannot come from a helper';
    else if (node.name?.data) problem = `The partial ${name} is not supported`;
    else if (!program) problem = `The partial ${name} could not be found`;
    else if ((node.params?.length ?? 0) > 1) problem = `The partial ${name} takes only one value`;
    else if (node.hash) problem = `The partial ${name} takes no named values`;

    const [argument] = this.readArguments(node, problem ? this.block(problem, node, scope) : scope);
    if (program && !problem && !scope.quiet) this.walkPartial(program, argument?.shape ?? scope.stack[scope.stack.length - 1]);
  }

  /** What is wrong with a call, apart from the values of its arguments. */
  private callProblem(node: HbsNode, use: HelperUse['use'], scope: Scope): string | undefined {
    const path = toPath(node.path);
    const name = path.original;
    if (!this.isHelper(path, scope)) return `The name ${name} is not a helper`;
    const helper = HELPERS.get(name);
    if (!helper) return MISLEADING_HELPERS.get(name) ?? `The helper ${name} is not supported`;
    if (helper.use !== use) return use === 'inline' ? `The helper ${name} needs a block` : `The helper ${name} cannot open a block`;
    if ((node.params?.length ?? 0) !== helper.args) return `The helper ${name} takes ${helper.args === 1 ? 'one argument' : 'two arguments'}`;
    // The `else` part never gets the names, whatever the helper is.
    if ((node.program?.blockParams?.length ?? 0) > (helper.blockParams ?? 0) || node.inverse?.blockParams?.length) {
      return `The helper ${name} does not give that many block parameters`;
    }
    return undefined;
  }

  private readArguments(node: HbsNode, scope: Scope): Argument[] {
    const values = (node.params ?? []).map((param) => this.readArgument(param, scope));
    this.readNamedValues(node, scope);
    return values;
  }

  private readNamedValues(node: HbsNode, scope: Scope): void {
    node.hash?.pairs.forEach((pair) => this.readArgument(pair.value, scope));
  }

  private readArgument(node: HbsNode, scope: Scope): Argument {
    if (node.type === 'PathExpression') {
      const path = toPath(node);
      const shape = this.lookUp(path, scope);
      return shape ? { shape, path } : { shape: ANY };
    }
    if (node.type === 'SubExpression') this.walkInlineCall(node, scope);
    return { shape: VALUE };
  }

  /** True when Handlebars calls the name instead of looking it up in the data. */
  private isCall(node: HbsNode, path: HbsPath, scope: Scope): boolean {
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
    } else if (isSimple({ ...path, parts: path.parts.slice(0, 1) }) && scope.blockParams.has(path.parts[0])) {
      index = 1;
      shape = scope.blockParams.get(path.parts[0]);
    } else {
      shape = scope.stack[scope.stack.length - 1 - path.depth];
    }
    for (; shape && index < path.parts.length; index++) {
      shape = memberOf(shape, path.parts[index]);
      if (shape) this.events.onMember(path, index, shape, block);
    }
    if (!shape) this.report({ kind: 'unknown', name: path.original }, path, scope);
    return shape;
  }

  /** Reports a construct that is not supported and returns the scope for what is inside it. */
  private block(message: string, node: { loc: HbsNode['loc'] }, scope: Scope): Scope {
    this.report({ kind: 'compile', message }, node, scope);
    return { ...scope, quiet: true };
  }

  private blockWhole(path: HbsPath, scope: Scope): void {
    this.block(`The value ${path.original} has several parts and cannot be printed as a whole`, path, scope);
  }

  private report(finding: Exclude<TemplateFinding, { kind: 'noSignatures' }>, node: { loc: HbsNode['loc'] }, scope: Scope): void {
    if (scope.quiet) return;
    this.events.onFinding?.(scope.inHtml ? { ...finding, line: node.loc.start.line } : finding);
  }
}
