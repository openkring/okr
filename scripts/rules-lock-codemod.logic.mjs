// Pure logic of rules-lock-codemod.mjs (spec 1.228 Plan E): finds every `allow` of a security rules file and puts the
// project write lock `writesOpen()` at the end of each write condition. No file access here.

const LOCK = 'writesOpen()';
/** The body of writesOpen() per service, blanks normalized: the existence of `security/lock` is the lock. */
const LOCK_BODY = {
  'cloud.firestore': 'return !exists(/databases/$(database)/documents/security/lock) || isOperator();',
  'firebase.storage': 'return !firestore.exists(/databases/(default)/documents/security/lock) || isOperator();',
};
const READS = new Set(['read', 'get', 'list']);
const WRITES = new Set(['write', 'create', 'update', 'delete']);

/** Firebase refuses a ruleset source above 256 KB. The check warns from WARN_SOURCE_BYTES on. */
export const MAX_SOURCE_BYTES = 256 * 1024;
export const WARN_SOURCE_BYTES = Math.floor(MAX_SOURCE_BYTES * 0.8);

export const RULES_FILES = ['firestore.rules', 'storage.rules', 'storage-private.rules'];

/**
 * Write allows that stay without the lock. Storage rules may read two distinct Firestore docs per evaluation, and the
 * caller's users doc plus the lock are two already. `methods` as written in the file; `only` = a text the condition
 * contains, where a path has several allows with the same methods. An entry must match exactly one allow.
 */
export const EXEMPT = {
  'storage-private.rules': [
    { path: '/b/{bucket}/o/tenant/{tenantId}/{modelType}/{key}/album/{sub}/{path=**}', methods: 'create', only: 'folderHasNoRoom(key) && resource == null',
      reason: 'album video in a folder: reads the users doc and the folder doc, the lock would be a third' },
    { path: '/b/{bucket}/o/tenant/{tenantId}/tracks/{tripKey}/{file}', methods: 'read,delete',
      reason: 'tracker thumbnail: reads the users doc and the trip doc, the lock would be a third' },
    { path: '/b/{bucket}/o/tenant/{tenantId}/tracks/{tripKey}/{file}', methods: 'create,update',
      reason: 'tracker thumbnail: reads the users doc and the trip doc, the lock would be a third' },
  ],
};

const lineOf = (src, pos) => src.slice(0, pos).split('\n').length;

/** `src` with comments and the content of strings blanked, same length: positions stay valid, only code is left. */
function codeOnly(src) {
  const out = src.split('');
  const blank = (from, to) => { for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '; };
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === '//') {
      const nl = src.indexOf('\n', i);
      const end = nl < 0 ? src.length : nl;
      blank(i, end);
      i = end;
    } else if (two === '/*') {
      const close = src.indexOf('*/', i + 2);
      if (close < 0) throw new Error(`line ${lineOf(src, i)}: comment is not closed`);
      blank(i, close + 2);
      i = close + 2;
    } else if (src[i] === "'" || src[i] === '"') {
      let end = i + 1;
      while (end < src.length && src[end] !== src[i] && src[end] !== '\n') end += src[end] === '\\' ? 2 : 1;
      if (src[end] !== src[i]) throw new Error(`line ${lineOf(src, i)}: string is not closed`);
      blank(i + 1, end);
      i = end + 1;
    } else {
      i++;
    }
  }
  return out.join('');
}

/**
 * Every `allow` statement: { start, end (after the `;`), methods, path, condStart, condEnd }. condStart/condEnd enclose the
 * condition without surrounding blanks and comments; both are -1 for an `allow` without a condition.
 */
function scan(src, code) {
  const allows = [];
  const stack = [];
  const token = /\bmatch\s+(\/\S*)\s*\{|(?<![\w.$])allow\s+([a-z]+(?:\s*,\s*[a-z]+)*)\s*([:;])|[{}]/g;
  let m;
  while ((m = token.exec(code))) {
    if (m[1] !== undefined) stack.push(m[1]);
    else if (m[0] === '{') stack.push('');
    else if (m[0] === '}') stack.pop();
    else {
      const methods = m[2].split(',').map((x) => x.trim());
      const unknown = methods.find((x) => !READS.has(x) && !WRITES.has(x));
      if (unknown) throw new Error(`line ${lineOf(src, m.index)}: unknown method ${unknown}`);
      const allow = { start: m.index, end: token.lastIndex, methods, path: stack.join(''), condStart: -1, condEnd: -1 };
      if (m[3] === ':') {
        const semi = code.indexOf(';', token.lastIndex);
        const head = /^\s*if\b\s*/.exec(code.slice(token.lastIndex, semi < 0 ? undefined : semi));
        if (semi < 0 || !head) throw new Error(`line ${lineOf(src, m.index)}: allow without «if … ;»`);
        allow.condStart = token.lastIndex + head[0].length;
        allow.condEnd = allow.condStart + code.slice(allow.condStart, semi).trimEnd().length;
        allow.end = semi + 1;
      }
      allows.push(allow);
      token.lastIndex = allow.end;
    }
  }
  return allows;
}

export function parseAllows(src) {
  return scan(src, codeOnly(src));
}

/** True when the condition (code only) is an && chain whose last operand is the lock, so that nothing passes around it. */
function endsWithLock(cond) {
  const flat = cond.replace(/\s+/g, ' ').trim();
  if (flat === LOCK) return true;
  if (!/&& ?writesOpen\(\)$/.test(flat)) return false;
  let depth = 0;
  for (let i = 0; i < flat.length; i++) {
    if ('([{'.includes(flat[i])) depth++;
    else if (')]}'.includes(flat[i])) depth--;
    else if (depth === 0 && (flat[i] === '?' || flat.startsWith('||', i))) return false;
  }
  return true;
}

const isFalse = (cond) => cond.replace(/[\s()]/g, '') === 'false';

/** Every allow with what the lock needs to know about it. */
function classify(src, exempt) {
  const code = codeOnly(src);
  return scan(src, code).map((a) => {
    const cond = a.condStart < 0 ? null : code.slice(a.condStart, a.condEnd);
    const writes = a.methods.filter((x) => WRITES.has(x));
    const reads = a.methods.filter((x) => READS.has(x));
    const needsLock = writes.length > 0 && (cond === null || !isFalse(cond));
    const exemption = needsLock ? exempt.find((e) => e.path === a.path && e.methods === a.methods.join(',')
      && (!e.only || src.slice(Math.max(a.condStart, 0), Math.max(a.condEnd, 0)).includes(e.only))) : undefined;
    return { ...a, writes, reads, needsLock, exemption, hasLock: cond !== null && endsWithLock(cond) };
  });
}

/** `src` with the lock on every write allow; a mixed allow is split so that its reads stay unlocked. Idempotent. */
export function applyLock(src, exempt) {
  let out = '';
  let pos = 0;
  for (const a of classify(src, exempt)) {
    if (!a.needsLock || a.exemption || (a.hasLock && a.reads.length === 0)) continue;
    out += src.slice(pos, a.start);
    const bare = a.condStart < 0;
    const cond = bare ? '' : src.slice(a.condStart, a.condEnd);
    const tail = bare ? ';' : src.slice(a.condEnd, a.end); // blanks or a comment before the `;`, and the `;`
    const lockedCond = bare || a.hasLock ? cond || LOCK : `(${cond}) && ${LOCK}`;
    if (a.reads.length > 0) {
      const indent = /(^|\n)([ \t]*)$/.exec(src.slice(0, a.start));
      out += `allow ${a.reads.join(', ')}${bare ? '' : `: if ${cond}`}${tail}${indent ? `\n${indent[2]}` : ' '}`;
      out += `allow ${a.writes.join(', ')}: if ${lockedCond}${tail}`;
    } else {
      const head = bare ? `allow ${a.writes.join(', ')}: if ` : src.slice(a.start, a.condStart);
      out += head + lockedCond + tail;
    }
    pos = a.end;
  }
  return out + src.slice(pos);
}

/** Findings { line, message }; empty = every write allow has the lock or is exempt, and the lock function is the agreed one. */
export function checkLock(src, exempt) {
  const findings = [];
  const allows = classify(src, exempt);
  const code = codeOnly(src);
  const definitions = code.match(/\bfunction\s+writesOpen\s*\(/g)?.length ?? 0;
  if (definitions !== 1) findings.push({ line: 1, message: `function ${LOCK} must be defined exactly once, found ${definitions}` });
  else {
    const body = /\bfunction\s+writesOpen\s*\(\s*\)\s*\{([^}]*)\}/.exec(code);
    const expected = LOCK_BODY[/\bservice\s+([\w.]+)/.exec(code)?.[1]];
    if (!expected || body?.[1].replace(/\s+/g, ' ').trim() !== expected) {
      findings.push({ line: body ? lineOf(src, body.index) : 1, message: `the body of ${LOCK} must be: ${expected ?? '(unknown service)'}` });
    }
  }
  for (const a of allows) {
    if (!a.needsLock || a.exemption) continue;
    const what = `${a.path}: allow ${a.methods.join(', ')}`;
    if (!a.hasLock) findings.push({ line: lineOf(src, a.start), message: `${what} — the condition does not end with && ${LOCK}` });
    else if (a.reads.length > 0) findings.push({ line: lineOf(src, a.start), message: `${what} — the lock would stop the reads too, split the allow` });
  }
  for (const e of exempt) {
    const matches = allows.filter((a) => a.exemption === e);
    if (matches.length > 1) {
      findings.push({ line: lineOf(src, matches[1].start), message: `exemption ${e.path} (${e.methods}) matches ${matches.length} allows, it must match one` });
    } else if (!matches.some((a) => !a.hasLock)) {
      findings.push({ line: 1, message: `stale exemption ${e.path} (${e.methods}): no unlocked write allow matches it` });
    }
  }
  return findings;
}

/** Number of write allows with the lock, exempt ones and literal `false` ones, for the summary line. */
export function countAllows(src, exempt) {
  const allows = classify(src, exempt);
  return {
    locked: allows.filter((a) => a.needsLock && !a.exemption && a.hasLock).length,
    exempt: allows.filter((a) => a.exemption).length,
    denied: allows.filter((a) => a.writes.length > 0 && !a.needsLock).length,
  };
}
