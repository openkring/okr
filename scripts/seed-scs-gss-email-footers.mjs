/**
 * One-off: footers «SCS Email default» and «GSS Email default», «Logo-only» and «E-Mail Standard» on the SCS footer, layout «GSS Logo-only».
 *   node scripts/seed-scs-gss-email-footers.mjs            # dry run
 *   node scripts/seed-scs-gss-email-footers.mjs --apply    # write
 * All in one batch. Refuses when a new doc exists already or one of the two layouts was changed or has an open draft.
 */
import { pathToFileURL } from 'node:url';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

const LOGO = 'email-layout-logo_scs';
const SCS_FOOTER = 'footer-email-default_scs';
const GSS_FOOTER = 'footer-email-default-gss_scs';
const GSS_LOGO = 'email-layout-logo-gss_scs';
const STANDARD = 'email-layout_scs';
/** The published version of each layout this script was written for. */
const EXPECTED = { [LOGO]: 3, [STANDARD]: 4 };
const BY = 'seed-scs-gss-email-footers';

/** Replaces the one occurrence of `find`; anything else means the source is not what this script was written for. */
function swap(text, find, replacement) {
  if (text.split(find).length !== 2) throw new Error(`expected exactly once: ${find}`);
  return text.replace(find, () => replacement);
}

/** Moves the inline footer table of the layout into its own text. */
function extractFooter(html, text) {
  const start = html.indexOf('<!-- Footer -->');
  const from = html.indexOf('<table', start);
  const to = html.indexOf('</table>', from) + '</table>'.length;
  if (start < 0 || from < start || to <= from) throw new Error('no inline footer in the layout');
  const at = text.indexOf('© {{year}}');
  if (at < 0) throw new Error('no inline footer in the text half');
  const footerHtml = html.slice(from, to).replace(/\n {10}/g, '\n');
  return {
    footer: { html: footerHtml, text: text.slice(at).trimEnd() },
    layout: { html: html.slice(0, from) + '{{{footer}}}' + html.slice(to), text: `${text.slice(0, at)}{{{footer}}}\n` },
  };
}

async function readLayout(db, key) {
  const ref = db.doc(`templates/${key}`);
  const source = (await ref.get()).data();
  if (source?.currentVersion !== EXPECTED[key] || source.draftVersion || source.footerKey) {
    throw new Error(`${key} is not the untouched version ${EXPECTED[key]}`);
  }
  const published = (await ref.collection('versions').doc(String(EXPECTED[key])).get()).data();
  return { source, published, ...extractFooter(published.html, published.text) };
}

export async function build(db) {
  const { source, published, footer: scs, layout } = await readLayout(db, LOGO);
  const standard = await readLayout(db, STANDARD);
  if (standard.footer.html !== scs.html || standard.footer.text !== scs.text) throw new Error('the two layouts have different footers');
  const d = new Date();
  const now = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const stamp = { createdAt: now, createdBy: BY, updatedAt: now, updatedBy: BY };

  const address = /\{\{#if contact_email\}\}[\s\S]*?\{\{\/if\}\}/;
  const gssHalf = (half, line) => swap(half, 'Seeclub Stäfa / bk', 'Gönnerverein Seeclub Stäfa (GSS) / bk').replace(address, line);
  const gss = { html: gssHalf(scs.html, '<br>kassier@seeclub.org'), text: gssHalf(scs.text, '\nkassier@seeclub.org') };
  const gssLayout = {
    html: swap(swap(layout.html, 'tenant/scs/logo/email-header.png', 'tenant/scs/logo/gss.png'),
      'Logo des Seeclub Stäfa', 'Logo des Gönnerverein Seeclub Stäfa'),
    text: layout.text,
  };

  const template = (name, extra) => ({
    ...source, name, index: `n:${name} c:${source.category} l:${source.language}`,
    status: 'published', currentVersion: 1, draftVersion: null, ...extra, ...stamp,
  });
  const version = (no, content, changelog, base = published) => ({
    ...base, ...content, version: no, status: 'published', changelog,
    publishedAt: now, publishedBy: BY, createdAt: now, createdBy: BY,
  });
  const footerDoc = (name, description) => template(name, { kind: 'footer', description, defaultOutputFormat: 'html', sampleData: '{}', footerKey: '' });
  const onScsFooter = (key, base, content) => ({
    doc: { footerKey: SCS_FOOTER, currentVersion: EXPECTED[key] + 1, status: 'published', updatedAt: now, updatedBy: BY },
    version: version(EXPECTED[key] + 1, content, 'Fusszeile aus der Vorlage SCS Email default', base),
  });
  return {
    create: {
      [SCS_FOOTER]: { doc: footerDoc('SCS Email default', 'Fusszeile der E-Mails des Seeclub Stäfa.'), version: version(1, scs, 'Aus Logo-only übernommen') },
      [GSS_FOOTER]: { doc: footerDoc('GSS Email default', 'Fusszeile der E-Mails des Gönnervereins Seeclub Stäfa.'), version: version(1, gss, 'Kopie von SCS Email default') },
      [GSS_LOGO]: {
        doc: template('GSS Logo-only', { footerKey: GSS_FOOTER, description: 'E-Mail mit kleinem Logo des Gönnervereins oben rechts und der Fusszeile «GSS Email default». Der Inhalt der Mail steht an der Stelle {{{content}}}.' }),
        version: version(1, gssLayout, 'Kopie von Logo-only'),
      },
    },
    update: { [LOGO]: onScsFooter(LOGO, published, layout), [STANDARD]: onScsFooter(STANDARD, standard.published, standard.layout) },
  };
}

async function main() {
  const apply = process.argv.includes('--apply');
  initializeApp({ projectId: 'bkaiser-org' });
  const db = getFirestore();
  const { create, update } = await build(db);
  const batch = db.batch();
  for (const [kind, docs] of Object.entries({ create, update })) {
    for (const [key, { doc, version }] of Object.entries(docs)) {
      const ref = db.doc(`templates/${key}`);
      if (kind === 'create' && (await ref.get()).exists) throw new Error(`templates/${key} exists already`);
      batch[kind](ref, doc);
      batch.create(ref.collection('versions').doc(String(version.version)), version);
      console.log(`${kind.toUpperCase()}  ${key} v${version.version}${doc.name ? ` «${doc.name}»` : ''}${doc.footerKey ? ` -> footer ${doc.footerKey}` : ''}`);
    }
  }
  if (apply) await batch.commit();
  console.log(apply ? '\nWritten.' : '\nDry run, nothing written. Pass --apply to write.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((e) => { console.error(e.message); process.exit(1); });
