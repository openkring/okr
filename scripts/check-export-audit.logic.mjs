/**
 * Finds client export calls without the `audit` argument (spec 1.228 Plan C).
 * Pure text scan, no I/O — see check-export-audit.mjs for the file walk.
 */

/** helper name -> number of arguments needed so the `audit` argument is present */
export const AUDIT_ARITY = {
  exportCsv: 4, // (data, fileName, sheetName?, audit?)
  downloadTextFile: 3, // (data, filename, audit?)
  downloadZipFile: 3, // (data, filename, audit?)
  downloadFilesAsZip: 4, // (entries, zipName, maxEntries?, audit?)
};

export const OPT_OUT = /\/\/\s*export-audit:\s*none\b/;

const CALL = new RegExp(`\\b(${Object.keys(AUDIT_ARITY).join('|')})\\s*\\(`, 'g');

/**
 * Walks from just after an opening `(` and returns { argCount, end } where end is the index of the matching `)`.
 * Handles nested (), [], {}, strings, template literals (with ${} nesting) and comments.
 */
export function parseArgs(text, start) {
  let depth = 0;
  let commas = 0;
  let hasToken = false;
  let trailingComma = false;
  let i = start;
  const skipString = (quote) => {
    i++;
    while (i < text.length && text[i] !== quote) {
      if (text[i] === '\\') i++;
      i++;
    }
  };
  const skipTemplate = () => {
    i++;
    while (i < text.length && text[i] !== '`') {
      if (text[i] === '\\') i++;
      else if (text[i] === '$' && text[i + 1] === '{') {
        i += 2;
        let d = 1;
        while (i < text.length && d > 0) {
          const c = text[i];
          if (c === '{') d++;
          else if (c === '}') d--;
          else if (c === '\'' || c === '"') skipString(c);
          else if (c === '`') skipTemplate();
          if (d > 0) i++;
        }
      }
      i++;
    }
  };
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && text[i + 1] === '*') { i = text.indexOf('*/', i + 2); if (i < 0) break; i++; continue; }
    if (c === '\'' || c === '"') { skipString(c); hasToken = true; trailingComma = false; continue; }
    if (c === '`') { skipTemplate(); hasToken = true; trailingComma = false; continue; }
    if (c === '(' || c === '[' || c === '{') { depth++; hasToken = true; trailingComma = false; continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        const argCount = hasToken ? commas + (trailingComma ? 0 : 1) : 0;
        return { argCount, end: i };
      }
      depth--;
      continue;
    }
    if (c === ',' && depth === 0) { commas++; trailingComma = true; continue; }
    if (!/\s/.test(c)) { hasToken = true; trailingComma = false; }
  }
  return null;
}

/** true when `s` holds a `//` outside a string / template literal */
export function hasLineComment(s) {
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '\'' || c === '"' || c === '`') quote = c;
    else if (c === '/' && s[i + 1] === '/') return true;
  }
  return false;
}

/** @returns {{ line: number, name: string, text: string }[]} */
export function findViolations(source) {
  const lines = source.split('\n');
  const out = [];
  CALL.lastIndex = 0;
  let m;
  while ((m = CALL.exec(source))) {
    const name = m[1];
    const idx = m.index;
    const lineNo = source.slice(0, idx).split('\n').length;
    const lineStart = source.lastIndexOf('\n', idx - 1) + 1;
    const before = source.slice(lineStart, idx);
    // a comment, a method call (store.exportCsv()), a declaration (function / async / get ... name()) is no call of the helper
    if (/^(\/\/|\*|\/\*)/.test(before.trimStart()) || hasLineComment(before)) continue;
    if (/\.\s*$/.test(before)) continue;
    if (/\b(function|async)\s+$/.test(before)) continue;
    const parsed = parseArgs(source, idx + m[0].length);
    if (!parsed) continue;
    // method shorthand in an object / class body: name(args) { ... } or name(args): T { ... }
    const after = source.slice(parsed.end + 1).match(/^\s*(:[^;={]*)?\{/);
    if (after && /^\s*(public |private |protected |static )*$/.test(before)) continue;
    if (parsed.argCount >= AUDIT_ARITY[name]) continue;
    if (lineNo >= 2 && OPT_OUT.test(lines[lineNo - 2])) continue;
    out.push({ line: lineNo, name, text: lines[lineNo - 1].trim() });
  }
  return out;
}
