import { test } from 'node:test';
import assert from 'node:assert/strict';

import { docForOkey, editedInApp, fillLayout, journalFooter, nextVersion, parseArgs, templateDocs } from './seed-email-templates.logic.mjs';

// Made-up values: the public repo names no tenant.
const ROW = {
  tenant: 'acme',
  logoUrl: 'https://img.example.test/tenant/acme/logo/email-header.png',
  logoAlt: 'Logo von Acme',
  logoWidth: 180,
  headerLink: 'https://www.acme.example',
  footerName: 'Acme AG',
  bandColor: '#014da2',
};
const NOW = '20261106';

test('fillLayout leaves Handlebars alone and fills every placeholder', () => {
  const source = '<a href="%%HEADER_LINK%%"><img src="%%LOGO_URL%%" alt="%%LOGO_ALT%%" width="%%LOGO_WIDTH%%"></a>\n{{{content}}} {{#if contact_email}}{{contact_email}}{{/if}} © {{year}} %%FOOTER_NAME%%';
  const out = fillLayout(source, ROW);
  assert.ok(!out.includes('%%'));
  assert.ok(out.includes('href="https://www.acme.example"'));
  assert.ok(out.includes('width="180"'));
  assert.ok(out.includes('© {{year}} Acme AG'));
  assert.ok(out.includes('{{{content}}} {{#if contact_email}}{{contact_email}}{{/if}}'));
});

test('fillLayout does not read "$&" in a value as a replacement pattern', () => {
  assert.equal(fillLayout('%%FOOTER_NAME%%', { ...ROW, footerName: 'A $& B' }), 'A $& B');
});

test('fillLayout throws on a row with a missing value', () => {
  assert.throws(() => fillLayout('%%LOGO_URL%% %%FOOTER_NAME%%', { ...ROW, logoUrl: '' }), /LOGO_URL/);
  assert.throws(() => fillLayout('%%HEADER_LINK%%', { ...ROW, headerLink: undefined }), /HEADER_LINK/);
});

test('fillLayout fills the band colour and accepts only #rrggbb, because it lands in a style attribute', () => {
  assert.equal(fillLayout('background:%%BAND_COLOR%%;', ROW), 'background:#014da2;');
  assert.throws(() => fillLayout('%%BAND_COLOR%%', { ...ROW, bandColor: 'red' }), /BAND_COLOR/);
  assert.throws(() => fillLayout('%%BAND_COLOR%%', { ...ROW, bandColor: '#014da2;" onload="x' }), /BAND_COLOR/);
  assert.throws(() => fillLayout('%%BAND_COLOR%%', { ...ROW, bandColor: undefined }), /BAND_COLOR/);
});

test('fillLayout throws on a placeholder it does not know and on a value that opens Handlebars', () => {
  assert.throws(() => fillLayout('%%SOMETHING_ELSE%%', ROW), /SOMETHING_ELSE/);
  assert.throws(() => fillLayout('%%FOOTER_NAME%%', { ...ROW, footerName: '{{content}}' }), /FOOTER_NAME/);
});

test('templateDocs writes system docs for the shared templates', () => {
  const docs = templateDocs(undefined, { now: NOW });
  assert.deepEqual(docs.map((d) => d.okey), ['email-layout-plain', 'email-text-password-reset']);
  for (const d of docs) {
    assert.deepEqual(d.template.tenants, ['system']);
    assert.equal(d.template.status, 'published');
    assert.equal(d.template.currentVersion, 1);
    assert.equal(d.template.isArchived, false);
    assert.equal(d.template.category, 'other');
    assert.equal(d.template.language, 'de');
    assert.equal(d.template.createdBy, 'seed');
    assert.equal(d.template.createdAt, NOW);
    assert.equal('draftVersion' in d.template, false);
    assert.equal(d.versionId, '1');
    assert.equal(d.version.status, 'published');
    assert.equal(d.version.publishedBy, 'seed');
    assert.deepEqual(d.version.partials, {});
    assert.deepEqual(d.version.assets, []);
    assert.equal(d.version.css, '');
  }
  const [plain, reset] = docs;
  assert.equal(plain.template.kind, 'emailLayout');
  assert.equal(reset.template.kind, 'emailText');
  assert.ok(reset.version.subject.includes('{{app_name}}'));
  assert.ok(reset.version.html.includes('{{{url}}}'));
  assert.ok(reset.version.text.includes('{{{url}}}'));
  assert.deepEqual(Object.keys(JSON.parse(reset.template.sampleData)).sort(), ['app_name', 'email', 'login_id', 'url']);
});

test('templateDocs writes tenants [id] and okey email-layout_<id> for a layout', () => {
  const docs = templateDocs(ROW, { now: NOW });
  assert.deepEqual(docs.map((x) => x.okey), ['email-layout_acme', 'email-layout-logo_acme']);
  const [d] = docs;
  assert.equal(d.okey, 'email-layout_acme');
  assert.deepEqual(d.template.tenants, ['acme']);
  assert.equal(d.template.kind, 'emailLayout');
  assert.ok(d.version.html.includes('src="https://img.example.test/tenant/acme/logo/email-header.png"'));
  assert.ok(d.version.html.includes('© {{year}} Acme AG'));
  assert.ok(d.version.html.includes('{{{content}}}'));
  assert.ok(d.version.text.includes('{{{content}}}'));
  assert.ok(!d.version.html.includes('%%') && !d.version.text.includes('%%'));
  assert.equal(d.version.subject, '');
});

test('the Logo-only layout has the logo mark top right, no band, and the standard footer', () => {
  const [standard, logo] = templateDocs(ROW, { now: NOW });
  assert.equal(logo.template.name, 'Logo-only');
  assert.deepEqual(logo.template.tenants, ['acme']);
  assert.ok(logo.version.html.includes('src="https://bkaiser.imgix.net/tenant/acme/logo/logo-master.png?w=128"'));
  assert.ok(logo.version.html.includes('align="right"'));
  assert.ok(!logo.version.html.includes('#014da2'));
  assert.ok(logo.version.html.includes('© {{year}} Acme AG'));
  assert.equal(logo.version.text, standard.version.text);
  assert.ok(templateDocs({ ...ROW, markUrl: 'https://img.example.test/mark.png' }, { now: NOW })[1].version.html.includes('src="https://img.example.test/mark.png"'));
  assert.ok(logo.version.html.includes('width="64"'));
  const wide = templateDocs({ ...ROW, markUrl: 'https://img.example.test/pennant.png', markWidth: 120 }, { now: NOW })[1].version.html;
  assert.ok(wide.includes('width="120"') && wide.includes('max-width:120px'));
  assert.throws(() => templateDocs({ ...ROW, markWidth: '120px;" onload="x' }, { now: NOW }), /MARK_WIDTH/);
});

const JOURNAL = {
  title: 'Polarfahrt 2030',
  bannerUrl: 'https://img.example.test/tenant/acme/app/banner.jpg',
  avatar1Url: 'https://img.example.test/a1.jpeg',
  avatar1Alt: 'Anna',
  avatar2Url: 'https://img.example.test/a2.jpeg',
  avatar2Alt: 'Ben',
  mascotUrl: 'https://img.example.test/tenant/acme/app/mascot.png',
  email: 'reise@acme.example',
};

test('a journal layout is seeded per entry of journals, with banner, photos, title and mascot footer', () => {
  assert.equal(templateDocs(ROW, { now: NOW }).length, 2);
  const docs = templateDocs({ ...ROW, journals: { '2030polar': JOURNAL } }, { now: NOW });
  assert.deepEqual(docs.map((x) => x.okey), ['email-layout_acme', 'email-layout-logo_acme', 'email-layout-journal-2030polar_acme', 'footer-journal-2030polar_acme']);
  const journal = docs[2];
  assert.equal(journal.template.kind, 'emailLayout');
  assert.deepEqual(journal.template.tenants, ['acme']);
  const html = journal.version.html;
  for (const value of Object.values(JOURNAL)) assert.ok(html.includes(value), value);
  assert.ok(html.includes('{{{content}}}'));
  assert.ok(!html.includes('%%'));
  assert.ok(journal.version.text.includes('{{{content}}}'));
  assert.ok(journal.version.text.includes('reise@acme.example'));
});

test('the journal layout refuses a footer address that is not one', () => {
  assert.throws(() => templateDocs({ ...ROW, journals: { j: { ...JOURNAL, email: 'x" onclick="y' } } }, { now: NOW }), /invalid value/);
});

test('docForOkey builds the journal layout from the row', () => {
  const doc = docForOkey('email-layout-journal-2030polar_acme', { acme: { ...ROW, journals: { '2030polar': JOURNAL } } }, { now: NOW, version: 2 });
  assert.equal(doc.okey, 'email-layout-journal-2030polar_acme');
  assert.equal(doc.versionId, '2');
  assert.throws(() => docForOkey('email-layout-journal-2030polar_acme', { acme: ROW }, { now: NOW }), /no journal 2030polar/);
  assert.throws(() => templateDocs({ ...ROW, journals: { 'a_b': JOURNAL } }, { now: NOW }), /not a usable journal key/);
});

test('each journal gets one footer of its own: mascot and mail link, named like the journal', () => {
  const rows = { ...ROW, journals: { '2030polar': JOURNAL, '2031tropic': { ...JOURNAL, title: 'Tropen 2031' } } };
  const docs = templateDocs(rows, { now: NOW }).filter((d) => d.template.kind === 'footer');
  assert.deepEqual(docs.map((d) => d.okey), ['footer-journal-2030polar_acme', 'footer-journal-2031tropic_acme']);
  assert.deepEqual(docs[1].template.name, 'Tropen 2031');
  const [footer] = docs;
  assert.deepEqual(footer, journalFooter(rows, '2030polar', NOW));
  assert.equal(footer.path, 'templates/footer-journal-2030polar_acme');
  assert.equal(footer.template.name, 'Polarfahrt 2030');
  assert.deepEqual(footer.template.tenants, ['acme']);
  assert.equal(footer.template.status, 'published');
  assert.equal(footer.template.currentVersion, 1);
  assert.equal(footer.template.isArchived, false);
  assert.equal(footer.template.defaultOutputFormat, 'html');
  assert.equal(footer.version.publishedBy, 'seed');
  assert.equal(footer.version.subject, '');
  assert.equal(footer.version.css, '');
  const { html, text } = footer.version;
  assert.ok(html.includes(`src="${JOURNAL.mascotUrl}"`));
  assert.ok(html.includes('href="mailto:reise@acme.example"'));
  assert.ok(html.includes('>reise@acme.example</a>'));
  assert.ok(text.includes('reise@acme.example'));
  assert.ok(!html.includes('%%') && !text.includes('%%'));
});

test('the footer is the last row of the journal layout as a table of its own', () => {
  const row = { ...ROW, journals: { j: JOURNAL } };
  const [, , layout, footer] = templateDocs(row, { now: NOW });
  const squeeze = (html) => html.replace(/\s*\n\s*/g, '');
  const lastRow = /<!-- Footer:[^>]*-->(<tr>.*<\/tr>)<\/table><\/td><\/tr><\/table><\/body>/.exec(squeeze(layout.version.html))[1];
  assert.ok(squeeze(footer.version.html).includes(lastRow));
  assert.match(footer.version.html.trim(), /^<table role="presentation" width="100%"[\s\S]*<\/table>$/);
  assert.ok(layout.version.text.endsWith(footer.version.text));
});

test('the footer refuses a mail address that is not one and a journal the row does not have', () => {
  assert.throws(() => journalFooter({ ...ROW, journals: { j: { ...JOURNAL, email: 'x" onclick="y' } } }, 'j', NOW), /invalid value/);
  assert.throws(() => journalFooter(ROW, 'j', NOW), /no journal j/);
  assert.throws(() => journalFooter({ ...ROW, journals: { a_b: JOURNAL } }, 'a_b', NOW), /not a usable journal key/);
  assert.throws(() => journalFooter({ ...ROW, journals: { j: { ...JOURNAL, title: '' } } }, 'j', NOW), /JOURNAL_TITLE/);
});

test('docForOkey builds the footer from the row', () => {
  const rows = { acme: { ...ROW, journals: { '2030polar': JOURNAL } } };
  const doc = docForOkey('footer-journal-2030polar_acme', rows, { now: NOW, version: 2 });
  assert.equal(doc.okey, 'footer-journal-2030polar_acme');
  assert.equal(doc.template.kind, 'footer');
  assert.equal(doc.versionId, '2');
  assert.throws(() => docForOkey('footer-journal-2030polar_nobody', rows, { now: NOW }), /nobody/);
});

test('editedInApp is false only when the seed wrote both the document and its published version', () => {
  const { template, version } = journalFooter({ ...ROW, journals: { j: JOURNAL } }, 'j', NOW);
  assert.equal(editedInApp(template, version), false);
  assert.equal(editedInApp({ ...template, updatedBy: 'member1' }, version), true);
  assert.equal(editedInApp(template, { ...version, publishedBy: 'member1' }), true);
  assert.equal(editedInApp(template, undefined), true);
});

test('the plain layout carries only the content, no app name', () => {
  const [plain] = templateDocs(undefined, { now: NOW });
  assert.ok(!plain.version.html.includes('{{app_name}}</p>'));
  assert.equal(plain.version.text.trim(), '{{{content}}}');
});

test('the search index follows getTemplateIndex: n:<name> c:<category> l:<language>', () => {
  const [d] = templateDocs(ROW, { now: NOW });
  assert.equal(d.template.index, `n:${d.template.name} c:other l:de`);
});

test('nextVersion is one above the current version', () => {
  assert.equal(nextVersion({ currentVersion: 1 }), 2);
  assert.equal(nextVersion({ currentVersion: 7 }), 8);
  assert.equal(nextVersion({}), 1);
});

test('docForOkey derives the layout row from the okey and finds shared and tenant-copy docs', () => {
  const rows = { acme: ROW };
  assert.equal(docForOkey('email-layout_acme', rows, { now: NOW }).template.tenants[0], 'acme');
  assert.deepEqual(docForOkey('email-layout-plain', rows, { now: NOW }).template.tenants, ['system']);
  assert.deepEqual(docForOkey('email-layout-plain_acme', rows, { now: NOW }).template.tenants, ['acme']);
  assert.deepEqual(docForOkey('email-text-password-reset_acme', rows, { now: NOW }).template.tenants, ['acme']);
  assert.throws(() => docForOkey('email-layout_nobody', rows, { now: NOW }), /nobody/);
  assert.throws(() => docForOkey('email-layout', rows, { now: NOW }), /email-layout/);
  assert.equal(docForOkey('email-layout-logo_acme', rows, { now: NOW }).template.name, 'Logo-only');
  assert.throws(() => docForOkey('email-layout-logo', rows, { now: NOW }), /email-layout-logo/);
  assert.throws(() => docForOkey('something-else', rows, { now: NOW }), /something-else/);
});

test('parseArgs: dry run by default, needs a target, --update takes an okey', () => {
  assert.deepEqual(parseArgs(['--tenant', 'acme', '--shared']), { apply: false, tenant: 'acme', shared: true, update: undefined });
  assert.equal(parseArgs(['--tenant', 'acme', '--apply']).apply, true);
  assert.equal(parseArgs(['--update', 'email-layout_acme']).update, 'email-layout_acme');
  assert.match(parseArgs([]).error, /Usage/);
  assert.match(parseArgs(['--tenant']).error, /--tenant/);
  assert.match(parseArgs(['--update']).error, /--update/);
  assert.match(parseArgs(['--bogus']).error, /--bogus/);
  assert.match(parseArgs(['--update', 'x', '--shared']).error, /alone/);
});
