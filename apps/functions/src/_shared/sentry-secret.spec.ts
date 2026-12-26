import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * `reportToSentry` does nothing without SENTRY_FUNCTIONS_DSN, and a function reads only the secrets it declares. This
 * reads the sources and follows every name from the function to `renderEmail` or `renderFooter`, so that a new function
 * that mails without the secret fails here. Names are matched by their text, and
 * only calls that name what they lead to are followed: not a handler that is looked up in a store at runtime.
 */

const SRC = resolve(__dirname, '..');
const SECRET = 'SENTRY_FUNCTIONS_DSN';
/** What makes a deployed function: the triggers of Firebase, `onSecureCall` and the factories of this repo. The handler is the last argument. */
const TRIGGER = /^(?:on[A-Z]\w*|beforeUser\w+|makeOpRouter|makeGatewayCallable|createdEmitter)$/;
const TARGETS = ['renderEmail', 'renderFooter'];

interface Module { declared: Map<string, ts.Node>; imported: Map<string, [file: string, name: string]>; passedOn: string[] }

const modules = new Map<string, Module>();

function fileOf(from: string, specifier: ts.Expression | undefined): string | undefined {
  if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) return undefined;
  const base = join(dirname(from), specifier.text);
  return [`${base}.ts`, join(base, 'index.ts')].find((file) => existsSync(file));
}

function parse(file: string): Module {
  const module: Module = { declared: new Map(), imported: new Map(), passedOn: [] };
  const names = (name: ts.BindingName): string[] =>
    ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => (ts.isBindingElement(element) ? names(element.name) : []));
  for (const statement of ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true).statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) names(declaration.name).forEach((name) => module.declared.set(name, declaration));
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      module.declared.set(statement.name.text, statement);
    } else if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      const from = fileOf(file, statement.moduleSpecifier);
      if (!from) continue;
      const clause = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
      if (!clause) module.passedOn.push(from);
      else if (ts.isNamespaceImport(clause) || ts.isNamespaceExport(clause)) module.imported.set(clause.name.text, [from, '*']);
      else for (const element of clause.elements) module.imported.set(element.name.text, [from, (element.propertyName ?? element.name).text]);
    }
  }
  return module;
}

const moduleOf = (file: string): Module => {
  const known = modules.get(file) ?? parse(file);
  modules.set(file, known);
  return known;
};

/** The declaration behind a name of a file, through imports and barrels. */
function find(file: string, name: string, seen = new Set<string>()): { file: string; name: string; node: ts.Node } | undefined {
  if (seen.has(`${file}#${name}`)) return undefined;
  seen.add(`${file}#${name}`);
  const { declared, imported, passedOn } = moduleOf(file);
  const node = declared.get(name);
  if (node) return { file, name, node };
  const from = imported.get(name);
  if (from) return find(from[0], from[1], seen);
  for (const other of passedOn) {
    const found = find(other, name, seen);
    if (found) return found;
  }
  return undefined;
}

/** Everything that the code in `start` can reach: names of declarations and texts. */
function reached(file: string, start: ts.Node[]): { names: Set<string>; texts: Set<string> } {
  const [names, texts, seen] = [new Set<string>(), new Set<string>(), new Set<ts.Node>()];
  const open = start.map((node) => ({ file, node }));
  for (let next = open.pop(); next; next = open.pop()) {
    const at = next.file;
    const follow = (from: string, name: string) => {
      const found = find(from, name);
      if (!found || seen.has(found.node)) return;
      seen.add(found.node);
      names.add(found.name);
      open.push({ file: found.file, node: found.node });
    };
    const visit = (node: ts.Node): void => {
      if (ts.isTypeNode(node)) return;
      if (ts.isStringLiteralLike(node)) texts.add(node.text);
      if (ts.isIdentifier(node)) follow(at, node.text);
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
        const space = moduleOf(at).imported.get(node.expression.text);
        if (space?.[1] === '*') follow(space[0], node.name.text);
      }
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        // `const { x } = await import('./y')`: every name of the statement around it may come from there
        const from = fileOf(at, node.arguments[0]);
        let around: ts.Node = node;
        while (around.parent && !ts.isStatement(around)) around = around.parent;
        const inside = (child: ts.Node): void => {
          if (ts.isIdentifier(child) && from) follow(from, child.text);
          ts.forEachChild(child, inside);
        };
        inside(around);
      }
      ts.forEachChild(node, visit);
    };
    visit(next.node);
  }
  return { names, texts };
}

const functions = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.ts') && !path.endsWith('.spec.ts') && !path.endsWith('.d.ts'))
  .map((path) => join(SRC, path))
  .flatMap((file) => [...moduleOf(file).declared].flatMap(([name, node]) => {
    const call = ts.isVariableDeclaration(node) ? node.initializer : undefined;
    if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || !TRIGGER.test(call.expression.text)) return [];
    if (!TARGETS.some((target) => reached(file, [call]).names.has(target))) return [];
    return [{ name, hasSecret: reached(file, call.arguments.slice(0, -1)).texts.has(SECRET) }];
  }));

describe('functions that render a mail or a footer', () => {
  it('are found, also through other modules', () => {
    expect(functions.map((f) => f.name)).toEqual(expect.arrayContaining(['journalGuest', 'manageJournalGuest', 'sendTestMailing', 'onNewsletterSignupCreated']));
  });

  it.each(functions)('$name can report to Sentry', ({ hasSecret }) => expect(hasSecret).toBe(true));
});
