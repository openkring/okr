// Pure logic of build-rules.mjs: the deployed form of a security rules file. No file access here.

/** The rules file that is stripped, and where its deployed form goes (`firestore.rules` in firebase.json). */
export const RULES_SOURCE = 'firestore.rules';
export const RULES_OUTPUT = 'dist/rules/firestore.rules';

/**
 * `src` without comments and without blanks around each line. Strings stay untouched, and so does the number of lines:
 * a line number in an error of Firebase or the emulator is the line in the source.
 */
export function stripRules(src) {
  const lineOf = (pos) => src.slice(0, pos).split('\n').length;
  let out = '';
  let i = 0;
  while (i < src.length) {
    const two = src.slice(i, i + 2);
    if (two === '//') {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
    } else if (two === '/*') {
      const close = src.indexOf('*/', i + 2);
      if (close < 0) throw new Error(`line ${lineOf(i)}: comment is not closed`);
      out += ' ' + src.slice(i, close + 2).replace(/[^\n]/g, ''); // the blank keeps `a/* */b` two tokens
      i = close + 2;
    } else if (src[i] === "'" || src[i] === '"') {
      let end = i + 1;
      while (end < src.length && src[end] !== src[i] && src[end] !== '\n') end += src[end] === '\\' ? 2 : 1;
      if (src[end] !== src[i]) throw new Error(`line ${lineOf(i)}: string is not closed`);
      out += src.slice(i, end + 1);
      i = end + 1;
    } else {
      out += src[i++];
    }
  }
  return out.split('\n').map((line) => line.trim()).join('\n');
}
