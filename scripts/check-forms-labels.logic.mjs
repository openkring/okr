/**
 * Rule 7 of check-forms: an ion-toggle / ion-radio must not be drawn with an empty label.
 *
 * Ionic decides once, at the first render, whether the control has a label (textContent !== '').
 * i18n signals start as '', so on a slow connection the label stays hidden for good, even after
 * the text arrived. ion-checkbox watches its content and corrects itself, so it is not checked.
 *
 * Safe: static text, a label that waits for its text (`@if (i18n.x(); as label)`), or whitespace
 * around the interpolation — Angular keeps it as one space, so the label is never empty.
 */
const CONTROL = /<(ion-toggle|ion-radio)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/\1>/g;

/** true when the inner markup can render as an empty string */
export function canRenderEmpty(inner, aliases = new Set()) {
  const withoutComments = inner.replace(/<!--[\s\S]*?-->/g, '');
  // the text nodes: everything between tags and control-flow blocks
  const nodes = withoutComments
    .replace(/\{\{([\s\S]*?)\}\}/g, (_, expr) => `\u0001${expr.trim().replace(/[<>{}@]/g, '')}\u0002`)
    .split(/<[^>]*>|@[^{]*\{|\}/);
  let interpolated = false;
  for (const node of nodes) {
    if (node.trim() === '') continue; // whitespace-only nodes are dropped by the compiler
    const exprs = [...node.matchAll(/\u0001([\s\S]*?)\u0002/g)].map((m) => m[1]);
    if (node.replace(/\u0001[\s\S]*?\u0002/g, '') !== '') return false;
    if (exprs.some((e) => aliases.has(e))) return false;
    interpolated = true;
  }
  return interpolated;
}

/** [{ index, tag }] for every toggle / radio in the source whose label can start empty */
export function emptyLabelControls(src) {
  const hits = [];
  for (const m of src.matchAll(CONTROL)) {
    const aliases = new Set([...src.slice(0, m.index).matchAll(/@if\s*\([^\n]*;\s*as\s+(\w+)\s*\)/g)].map((a) => a[1]));
    if (canRenderEmpty(m[3], aliases)) hits.push({ index: m.index, tag: m[1] });
  }
  return hits;
}
