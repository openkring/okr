/** Pure planning logic of publish-privacy-3-0-0.mjs. */

export const PAGE_ID = 'privacy';
/** Shared table sections that become articles; the operator table is replaced by one article per tenant. */
export const OLD_OPERATOR = 'privacy_operator';
export const NEW_OPERATOR = '@TID@_privacy_operator';

const BRUNO = { name: 'Bruno Kaiser', address: 'Rainstrasse 65, 8712 Stäfa', email: 'webadmin@bkaiser.com' };
const GMBH = { name: 'bkaiser GmbH', address: 'Rainstrasse 65, 8712 Stäfa', email: 'info@bkaiser.ch' };

/** Chapter 3 per tenant: who is responsible. Only contact addresses that are already public. */
export const OPERATORS = {
  scs: { name: 'Seeclub Stäfa', address: '8712 Stäfa', email: 'info@seeclub.org' },
  la21staefa: { name: 'Lokale Agenda 21 Stäfa', address: 'Bauertacherweg 4, 8712 Stäfa', email: 'info@la21staefa.ch' },
  sswm: { name: 'Stiftung Seniorenwohnungen Männedorf', address: 'Haldenstrasse 60, 8708 Männedorf', email: 'info@senioren-maennedorf.ch' },
  p13: BRUNO,
  sc7: BRUNO,
  elab: BRUNO,
  kwa: BRUNO,
  bka: BRUNO,
  bkg: GMBH,
  kring: GMBH,
  okr: GMBH,
};

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text) {
  return escapeHtml(text)
    .replace(/\[([^\]]+)\]\((https:[^)\s]+)\)/g, '<a href="$2" target="_blank">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>');
}

/** The small markdown subset of text.md → the html the article editor writes. `##` is h1 and `###` h2, as in the old text. */
export function toHtml(md) {
  const out = [];
  let items = [];
  const flush = () => {
    if (items.length) out.push(`<ul>${items.map((i) => `<li><p>${inline(i)}</p></li>`).join('')}</ul>`);
    items = [];
  };
  for (const raw of md.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('- ')) {
      items.push(line.slice(2));
      continue;
    }
    flush();
    if (!line) continue;
    if (line.startsWith('### ')) out.push(`<h2>${inline(line.slice(4))}</h2>`);
    else if (line.startsWith('## ')) out.push(`<h1>${inline(line.slice(3))}</h1>`);
    else out.push(`<p>${inline(line)}</p>`);
  }
  flush();
  return out.join('');
}

/** text.md → Map of section key → html. */
export function parseChapters(source, swissDate) {
  const chapters = new Map();
  for (const part of source.split(/^=== /m).slice(1)) {
    const end = part.indexOf('\n');
    chapters.set(part.slice(0, end).trim(), toHtml(part.slice(end + 1).replaceAll('@DATE@', swissDate)));
  }
  return chapters;
}

export function operatorHtml({ name, address, email }) {
  return `<ul><li><p><strong>Name:</strong> ${escapeHtml(name)}</p></li><li><p><strong>Adresse:</strong> ${escapeHtml(address)}</p></li>`
    + `<li><p><strong>Kontakt für Datenschutzfragen:</strong> <a href="mailto:${email}">${email}</a></p></li></ul>`;
}

const textBlock = (html) => ({ id: 'classic-text', type: 'text', html });

/** An existing chapter (or a tenant's own copy of it) gets the new text. */
export function planSection(doc, html) {
  if (!doc) return { action: 'error', reason: 'section not found' };
  if (doc.isArchived) return { action: 'skip', reason: 'archived' };
  const blocks = doc.properties?.blocks ?? [];
  if (doc.type === 'article' && (blocks.length !== 1 || blocks[0].type !== 'text')) return { action: 'error', reason: 'not exactly one text block' };
  if (doc.type !== 'article' && doc.type !== 'table') return { action: 'error', reason: `unexpected type ${doc.type}` };
  if (doc.type === 'article' && blocks[0].html === html) return { action: 'skip', reason: 'up to date' };
  return {
    action: 'update',
    reason: doc.type === 'table' ? 'table → article' : 'new text',
    patch: { type: 'article', properties: { blocks: [textBlock(html)] }, index: (doc.index ?? '').replace('t:table', 't:article') },
  };
}

/** The operator article of one tenant, shaped like the shared chapter it stands beside. */
export function planOperator(existing, template, tenantId, operator) {
  const id = `${tenantId}_privacy_operator`;
  const html = operatorHtml(operator);
  if (existing) return existing.tenants?.includes(tenantId) ? planSection(existing, html) : { action: 'error', reason: 'belongs to another tenant' };
  return {
    action: 'create',
    reason: `${operator.name}, ${operator.address}, ${operator.email}`,
    patch: { ...template, name: id, tenants: [tenantId], properties: { blocks: [textBlock(html)] }, index: `n:${id} t:article tt: st:` },
  };
}

export function planPage(page) {
  const sections = page?.sections ?? [];
  if (sections.includes(NEW_OPERATOR)) return { action: 'skip', reason: 'lists the operator per tenant' };
  if (sections.filter((s) => s === OLD_OPERATOR).length !== 1) return { action: 'error', reason: `does not list ${OLD_OPERATOR} once` };
  return {
    action: 'update',
    reason: `${OLD_OPERATOR} → ${NEW_OPERATOR}, title «Datenschutzerklärung»`,
    patch: { sections: sections.map((s) => (s === OLD_OPERATOR ? NEW_OPERATOR : s)), title: 'Datenschutzerklärung' },
  };
}

/** Every tenant that shows the page needs an operator, else its chapter 3 would be empty. */
export function missingOperators(page) {
  return (page?.tenants ?? []).filter((t) => t !== 'system' && !OPERATORS[t]);
}
