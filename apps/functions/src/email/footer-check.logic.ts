// apps/functions/src/email/footer-check.logic.ts
// What a footer template may hold (spec: footers of mails and guest pages). A footer is tenant-editable and goes
// into mails with personal links, so it is checked before it is filled, and again on what came out.
import { Parser } from 'htmlparser2';
import { PAGE_CONTENT_SLOT } from '../calendar/mail';
import { BLOCK_PLACEHOLDER } from './personal-mail.logic';

/** Why a footer is refused. A fixed name each, never template source: safe to log. */
export type FooterFault = 'render-failed' | 'too-long' | 'not-plain' | 'reserved-address' | 'misnested';

/** The longest half of a footer in bytes, as it is written and again as it is filled. */
const MAX_BYTES = 100 * 1024;
/** The most `{{` in a half. Parsing deeply nested conditions takes seconds, and each one is compiled. */
const MAX_PLACEHOLDERS = 200;

export function isTooLong(half: string): boolean {
  return Buffer.byteLength(half) > MAX_BYTES;
}

export function hasTooManyPlaceholders(source: string): boolean {
  return source.split('{{').length - 1 > MAX_PLACEHOLDERS;
}

/**
 * Whether no tag of a source holds a parenthesis, a string or a literal name (`[a]`). The parser takes a minute
 * for 100 KB of nested parentheses, so this runs before it. Strings and literal names go too because they can hold a
 * `}}`: without them the first `}}` really is the end of a tag, and none can hide in one. (A string is never plain
 * anyway; `{{[a]}}` would be, it means the same as `{{a}}`.) A raw block (`{{{{`) is refused at once.
 *
 * It follows the tokens of Handlebars: `\{{` is text and `\\{{` is not, and a comment runs to its own end. Where the
 * parser stops with an error anyway (an unclosed comment, a stray character in a tag) it looks no further there, so
 * that the author still reads the line of the error. One pass; only the end of a comment is searched again, at most
 * once per `{{`, which `hasTooManyPlaceholders` limits.
 */
export function hasOnlySimpleTags(source: string): boolean {
  for (let open = source.indexOf('{{'); open >= 0;) {
    let at = open + 2;
    if (source[open - 1] !== '\\' || source[open - 2] === '\\') {
      if (source.startsWith('{{', at)) return false;
      if (source[at] === '~') at++;
      if (source[at] === '!') {
        const end = source.startsWith('--', at + 1) ? /--~?\}\}/g : /\}\}/g;
        end.lastIndex = at + 1;
        if (!end.test(source)) return true;
        at = end.lastIndex;
      } else {
        const stop = /[(["'{}<]/g;
        stop.lastIndex = source[at] === '{' ? at + 1 : at;
        const found = stop.exec(source);
        if (!found) return true;
        if (!'{}<'.includes(found[0])) return false;
        at = found.index;
      }
    }
    open = source.indexOf('{{', at);
  }
  return true;
}

/** A variable by its bare name: no path, no data (`@root`), no `this`, and no name of a helper. */
function isPlainName(node: hbs.AST.Node, helpers: ReadonlySet<string>): boolean {
  if (node.type !== 'PathExpression') return false;
  const { data, depth, parts, original } = node as hbs.AST.PathExpression;
  return !data && depth === 0 && parts.length === 1 && original === parts[0] && !helpers.has(original);
}

function isPlainStatement(node: hbs.AST.Statement, helpers: ReadonlySet<string>): boolean {
  if (node.type === 'ContentStatement' || node.type === 'CommentStatement') return true;
  if (node.type === 'MustacheStatement') {
    const { path, params, hash } = node as hbs.AST.MustacheStatement;
    return params.length === 0 && !hash && isPlainName(path, helpers);
  }
  if (node.type !== 'BlockStatement') return false;
  const { path, params, hash, program, inverse } = node as hbs.AST.BlockStatement;
  return (path.original === 'if' || path.original === 'unless')
    && params.length === 1 && !hash && isPlainName(params[0], helpers)
    && [program, inverse].every((part) => !part || isPlainProgram(part, helpers));
}

/**
 * Whether a parsed template holds only text, comments, plain variables and `if` / `unless` / `else`. This is a
 * list of what is allowed: any other statement (loop, partial, inline partial, decorator, raw block) is
 * refused, so a small footer cannot grow while it is filled.
 */
export function isPlainProgram(program: hbs.AST.Program, helpers: ReadonlySet<string>): boolean {
  return !program.blockParams?.length && program.body.every((node) => isPlainStatement(node, helpers));
}

/** `text` with its character references decoded once, whatever tags it holds. */
function decodeReferences(text: string): string {
  let decoded = '';
  const parser = new Parser({ ontext: (part) => { decoded += part; } }, { decodeEntities: true });
  parser.end(text.replace(/</g, '&lt;'));
  return decoded;
}

/** `text` as a client may read an address: references and percent codes decoded, no spaces or invisible characters, one case. */
function plainForm(text: string): string {
  let form = text;
  // Nothing after us decodes more than twice; the bound keeps a long chain of `&amp;amp;…` cheap.
  for (let round = 0; round < 5; round++) {
    const next = decodeReferences(form).replace(/%([0-7][0-9a-f])/gi, (_code, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    if (next === form) break;
    form = next;
  }
  return form.normalize('NFKC').replace(/[\s\p{Cc}\p{Cf}]/gu, '').toLowerCase();
}

// Every fixed text that a later step replaces: the personal links of a Versand and the content slot of a page
// frame. The other stand-ins (reset link, journal content) are random per mail. Only the last part of an address
// counts, so another spelling of its host does not matter. Built on first use, not on a cold start.
let reservedForms: string[] | undefined;
function reserved(): string[] {
  reservedForms ??= [...Object.values(BLOCK_PLACEHOLDER), PAGE_CONTENT_SLOT].map((text) => plainForm(text.split('/').pop() ?? text));
  return reservedForms;
}

/** Whether a text holds something that a later step replaces, also in an encoded form. */
export function holdsReserved(text: string): boolean {
  const form = plainForm(text);
  return reserved().some((part) => form.includes(part));
}
