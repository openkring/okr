import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Handlebars from 'handlebars';
import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: vi.fn() }));
vi.mock('../srv/sentry', () => ({ reportToSentry: vi.fn(async () => true) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { logger } from 'firebase-functions/v2';
import { getAppEmailConfig } from '../auth/email-templates';
import { PAGE_CONTENT_SLOT } from '../calendar/mail';
import { reportToSentry } from '../srv/sentry';
import { ANSWER_URL_PLACEHOLDER, UNSUBSCRIBE_URL_PLACEHOLDER } from './personal-mail.logic';
import { FOOTER_REPORTS_MAX, footerReports, renderFooter, renderFooterVersion, reportFooterFault } from './render-footer';
import type { StoredTemplate } from './render-email.logic';
import type { TemplateReader } from './template-reader';

interface Entry {
  doc?: StoredTemplate;
  version?: { html?: string; text?: string; status?: string };
}

const readerOf = (entries: Record<string, Entry>): TemplateReader => async (okey) => {
  const entry = entries[okey];
  return { doc: entry?.doc, version: entry?.version as never };
};

const doc = (tenant: string, extra: Partial<StoredTemplate> = {}): StoredTemplate => ({ kind: 'footer', tenants: [tenant], currentVersion: 1, ...extra });
const VERSION = {
  status: 'published',
  html: '<p>{{app_name}} <a href="{{app_url}}">App</a> {{year}}{{#if contact_email}} {{contact_email}}{{/if}}</p>',
  text: '{{app_name}} {{app_url}} {{year}}{{#if contact_email}} {{contact_email}}{{/if}}',
};
const config = (contactEmail: string) => ({ appName: 'Seeclub', appDomain: 'app.example.org', contactEmail }) as never;
const year = new Date().getFullYear();
const wrapped = (html: string): string => `<section style="overflow:hidden">${html}</section>`;
// a parse error quotes the source around the fault, here the address
const FAULT_BESIDE_ADDRESS = '<p>anna@example.org</p>{{#if a}}anna@example.org';

beforeEach(() => {
  vi.clearAllMocks();
  footerReports.clear();
  vi.mocked(getAppEmailConfig).mockResolvedValue(config('a&b@example.org'));
  vi.mocked(reportToSentry).mockResolvedValue(true);
});

describe('renderFooter', () => {
  it.each(['', undefined])('gives nothing and logs nothing for the key %j', async (key) => {
    expect(await renderFooter('scs', key, readerOf({}))).toBeUndefined();
    expect(logger.error).not.toHaveBeenCalled();
    expect(reportToSentry).not.toHaveBeenCalled();
  });

  it.each([['f_scs', 'scs'], ['f', 'system']])('fills the published footer %s of %s', async (key, owner) => {
    const footer = await renderFooter('scs', key, readerOf({ [key]: { doc: doc(owner), version: VERSION } }));
    expect(footer).toEqual({
      html: wrapped(`<p>Seeclub <a href="https://app.example.org">App</a> ${year} a&amp;b@example.org</p>`),
      text: `Seeclub https://app.example.org ${year} a&b@example.org`,
    });
  });

  it('cleans the html after filling it, and leaves the text alone', async () => {
    vi.mocked(getAppEmailConfig).mockResolvedValue(config('javascript:alert(1)'));
    const version = { status: 'published', html: '<a href="{{contact_email}}">x</a>', text: '<{{contact_email}}>' };
    expect(await renderFooter('scs', 'f_scs', readerOf({ f_scs: { doc: doc('scs'), version } }))).toEqual({ html: wrapped('<a>x</a>'), text: '<javascript:alert(1)>' });
  });

  it('leaves the contact part out without a contact address', async () => {
    vi.mocked(getAppEmailConfig).mockResolvedValue(config(''));
    const footer = await renderFooter('scs', 'f_scs', readerOf({ f_scs: { doc: doc('scs'), version: VERSION } }));
    expect(footer?.text).toBe(`Seeclub https://app.example.org ${year}`);
    expect(footer?.html).toContain(`${year}</p></section>`);
  });

  const unusable: [string, Entry][] = [
    ['archived', { doc: doc('scs', { isArchived: true }), version: VERSION }],
    ['never published', { doc: doc('scs', { currentVersion: 0 }), version: VERSION }],
    ['a draft version', { doc: doc('scs'), version: { ...VERSION, status: 'draft' } }],
    ['another tenant', { doc: doc('p13'), version: VERSION }],
    ['shared with another tenant', { doc: doc('scs', { tenants: ['scs', 'p13'] }), version: VERSION }],
    ['an email layout', { doc: doc('scs', { kind: 'emailLayout' }), version: VERSION }],
    ['a missing doc', {}],
    ['faulty', { doc: doc('scs'), version: { ...VERSION, html: '{{#if contact_email}}x' } }],
  ];

  it.each(unusable)('gives nothing and reports: %s', async (_name, entry) => {
    expect(await renderFooter('scs', 'f_scs', readerOf({ f_scs: entry }))).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ tenantId: 'scs', footerKey: 'f_scs' }));
    expect(reportToSentry).toHaveBeenCalledWith(expect.objectContaining({ tags: { appId: 'scs', footerKey: 'f_scs', reason: expect.any(String) }, fingerprint: ['footer-template', 'f_scs'] }));
  });

  it('keeps the source of a faulty footer, and so its addresses, out of the log and out of Sentry', async () => {
    const version = { ...VERSION, html: FAULT_BESIDE_ADDRESS };
    expect(await renderFooter('scs', 'f_scs', readerOf({ f_scs: { doc: doc('scs'), version } }))).toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), { tenantId: 'scs', footerKey: 'f_scs', reason: 'Parse error on line 1' });
    expect(JSON.stringify([vi.mocked(logger.error).mock.calls, vi.mocked(reportToSentry).mock.calls])).not.toContain('anna@');
  });

  it('logs a fixed reason for an unusable footer and for any other failure', async () => {
    await renderFooter('scs', 'f_scs', readerOf({}));
    await renderFooter('scs', 'f_scs', async () => { throw new Error('anna@example.org'); });
    expect(vi.mocked(logger.error).mock.calls.map((call) => (call[1] as { reason: string }).reason)).toEqual(['not-usable', 'render-failed']);
  });

  it('sends one Sentry event per footer and reason, but logs every call', async () => {
    for (let i = 0; i < 3; i++) await renderFooter('scs', 'f_scs', readerOf({}));
    expect(logger.error).toHaveBeenCalledTimes(3);
    expect(reportToSentry).toHaveBeenCalledTimes(1);
    await renderFooter('scs', 'other', readerOf({}));
    await renderFooter('scs', 'f_scs', async () => { throw new Error('down'); });
    expect(reportToSentry).toHaveBeenCalledTimes(3);
  });

  it.each<[string, () => void]>([
    ['refused', () => vi.mocked(reportToSentry).mockResolvedValueOnce(false)],
    ['failed', () => vi.mocked(reportToSentry).mockRejectedValueOnce(new Error('down'))],
  ])('reports again after a report that %s, with the reason to search for', async (_name, fail) => {
    fail();
    for (let i = 0; i < 3; i++) await reportFooterFault('scs', 'f_scs', 'too-long');
    expect(reportToSentry).toHaveBeenCalledTimes(2);
    expect(reportToSentry).toHaveBeenLastCalledWith(expect.objectContaining({ tags: { appId: 'scs', footerKey: 'f_scs', reason: 'too-long' } }));
  });

  it('does not wait for a report that is still on its way', async () => {
    vi.mocked(reportToSentry).mockReturnValue(new Promise<boolean>(() => undefined));
    void reportFooterFault('scs', 'f_scs', 'not-usable');
    await reportFooterFault('scs', 'f_scs', 'not-usable');
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it('remembers a limited number of reports and forgets the oldest', async () => {
    for (let i = 0; i <= FOOTER_REPORTS_MAX; i++) await reportFooterFault('scs', `f${i}`, 'not-usable');
    expect(footerReports.size).toBe(FOOTER_REPORTS_MAX);
    vi.mocked(reportToSentry).mockClear();
    await reportFooterFault('scs', `f${FOOTER_REPORTS_MAX}`, 'not-usable');
    expect(reportToSentry).not.toHaveBeenCalled();
    await reportFooterFault('scs', 'f0', 'not-usable');
    expect(reportToSentry).toHaveBeenCalledTimes(1);
  });

  it('reads the footer once, also a shared one', async () => {
    const read = vi.fn(readerOf({ f: { doc: doc('system'), version: VERSION } }));
    expect(await renderFooter('scs', 'f', read)).toBeDefined();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('never throws: the read, the app config or the report may fail', async () => {
    expect(await renderFooter('scs', 'f_scs', async () => { throw new Error('down'); })).toBeUndefined();
    vi.mocked(getAppEmailConfig).mockRejectedValue(new Error('down'));
    vi.mocked(reportToSentry).mockRejectedValue(new Error('down'));
    expect(await renderFooter('scs', 'f_scs', readerOf({ f_scs: { doc: doc('scs'), version: VERSION } }))).toBeUndefined();
    expect(logger.error).toHaveBeenCalledTimes(2);
  });
});

/** The html and text of a published footer, or the reason it was refused for. */
async function outcome(version: { html?: string; text?: string }): Promise<{ html: string; text: string } | string> {
  const footer = await renderFooter('scs', 'f_scs', readerOf({ f_scs: { doc: doc('scs'), version: { status: 'published', html: '', text: '', ...version } } }));
  if (footer) return footer;
  expect(logger.error).toHaveBeenCalledTimes(1);
  return (vi.mocked(logger.error).mock.calls[0][1] as { reason: string }).reason;
}

describe('what a footer template may hold', () => {
  it('fills variables, conditions and comments', async () => {
    const source = '{{! a }}{{!-- b --}}{{app_name}}{{{app_name}}}{{&app_name}}{{#if gone}}x{{else if app_name}}1{{else}}y{{/if}}{{#unless gone}}2{{/unless}}{{^if gone}}3{{/if}}[{{url}}]{{~#if app_name~}} 4 {{~/if~}}';
    expect(await outcome({ html: source, text: source })).toEqual({ html: wrapped('SeeclubSeeclubSeeclub123[]4'), text: 'SeeclubSeeclubSeeclub123[]4' });
  });

  const REFUSED = [
    '{{#each @root}}{{#each @root}}x{{/each}}{{/each}}', '{{#with @root}}{{#with this}}x{{/with}}{{/with}}', '{{#if app_name}}{{#each this}}x{{/each}}{{/if}}',
    '{{#if gone}}x{{else}}{{#each this}}x{{/each}}{{/if}}', '{{#if gone}}{{else with this}}x{{/if}}',
    '{{#*inline "a"}}{{> a}}{{> a}}{{/inline}}{{> a}}', '{{> a}}', '{{#> a}}x{{/a}}', '{{* a}}',
    '{{#app_name}}x{{/app_name}}', '{{^app_name}}x{{/app_name}}', '{{{{raw}}}}x{{{{/raw}}}}',
    '{{lookup this "app_name"}}', '{{log}}', '{{log this}}', '{{each}}', '{{helperMissing}}', '{{app_name year}}', '{{app_name a=1}}',
    '{{#if (lookup this "x")}}x{{/if}}', '{{#if app_name as |a|}}x{{/if}}', '{{#if app_name includeZero=true}}x{{/if}}', '{{#if app_name year}}x{{/if}}', '{{#./if app_name}}x{{/./if}}',
    '{{this}}', '{{.}}', '{{@root}}', '{{@root.app_name}}', '{{../app_name}}', '{{app_name.length}}', '{{#if app_name.length}}x{{/if}}', '{{#if this}}x{{/if}}', '{{"app_name"}}', '{{1}}',
  ];
  it.each(REFUSED)('refuses %s in either half, before anything is rendered', async (source) => {
    expect(await outcome({ html: source })).toBe('not-plain');
    vi.mocked(logger.error).mockClear();
    expect(await outcome({ text: source })).toBe('not-plain');
  });

  it('refuses the nest that filled the memory, at once', async () => {
    const levels = 9;
    const source = '{{#each @root}}'.repeat(levels) + 'x' + '{{/each}}'.repeat(levels);
    const before = Date.now();
    expect(await outcome({ html: source })).toBe('not-plain');
    expect(Date.now() - before).toBeLessThan(1000);
  });

  // About 99 KB of what the parser is slow on: it took up to a minute, and blocked the process meanwhile.
  const DEEP = Math.floor((99 * 1024) / 4);
  it.each([
    ['parameters', '{{a ' + '(a '.repeat(DEEP) + ')'.repeat(DEEP) + '}}'],
    ['parameters, never closed', '{{a ' + '(a '.repeat(DEEP) + '}}'],
    ['a condition', '{{#if ' + '(a '.repeat(DEEP) + ')'.repeat(DEEP) + '}}x{{/if}}'],
    ['a condition, never closed', '{{#if ' + '(a '.repeat(DEEP)],
    ['named parameters', '{{a ' + 'b=(a '.repeat(DEEP * 0.6) + ')'.repeat(DEEP * 0.6) + '}}'],
    ['named parameters, never closed', '{{a ' + 'b=(a '.repeat(DEEP * 0.6) + '}}'],
    ['a tag behind a string', '{{a "}}" (a)}}'],
    ['a tag behind a literal name', '{{[}}] (a)}}'],
    ['a tag behind an escaped comment', '\\{{!-- {{a (a)}} --}}'],
    ['a tag behind an escaped backslash', '\\\\{{a (a)}}'],
    ['a tag behind a comment', '{{! -- }}{{a (a)}}{{!-- --}}'],
    ['a triple tag', '{{{a (a)}}}'],
    ['a raw block', '{{{{(a)}}}}x{{{{/a}}}}'],
    ['a tag that starts in an escaped one', '\\{{{{a (a)}}'],
  ])('never parses parentheses in %s', async (_name, source) => {
    const nothing = Handlebars.parse('');
    const parse = vi.spyOn(Handlebars, 'parse').mockReturnValue(nothing);
    try {
      expect(await outcome({ html: source })).toBe('not-plain');
      vi.mocked(logger.error).mockClear();
      expect(await outcome({ text: source })).toBe('not-plain');
      expect(parse).toHaveBeenCalledTimes(1); // the empty html half of the second footer
      expect(parse).toHaveBeenCalledWith('');
    } finally {
      parse.mockRestore();
    }
  });

  it.each([
    ['text', '{{app_name}} (Schweiz), +41 (0)44 123 45 67', 'Seeclub (Schweiz), +41 (0)44 123 45 67'],
    ['a comment', 'a{{! (b) "c" }}{{!-- (d {{e}} --}}{{~!-- [ --~}} f', 'af'],
    ['an escaped tag', '\\{{a (b)}} {{app_name}}', '{{a (b)}} Seeclub'],
  ])('keeps parentheses in %s', async (_name, source, expected) => {
    expect(await outcome({ html: source, text: source })).toEqual({ html: wrapped(expected), text: expected });
  });

  it.each(['{{app_name} (Schweiz)', '{{app_name <b title="x">(Schweiz)</b>', '{{!-- (Schweiz)'])('still names the line of a broken tag: %s', async (source) => {
    expect(await outcome({ html: `a\n${source}` })).toMatch(/^(?:Parse|Lexical) error on line 2$/);
  });

  it.each([
    ['source', 'a'.repeat(100 * 1024 + 1)],
    ['number of placeholders', '{{gone}}'.repeat(201)],
    ['nest of conditions', '{{#if app_name}}'.repeat(4000) + '{{/if}}'.repeat(4000)],
  ])('refuses a %s that is too long, in either half', async (_name, source) => {
    expect(await outcome({ html: source })).toBe('too-long');
    vi.mocked(logger.error).mockClear();
    expect(await outcome({ text: source })).toBe('too-long');
  });

  it('refuses a half that is too long once it is filled', async () => {
    vi.mocked(getAppEmailConfig).mockResolvedValue({ appName: 'n'.repeat(1024), appDomain: 'a.ch', contactEmail: '' } as never);
    expect(await outcome({ html: '{{app_name}}'.repeat(101) })).toBe('too-long');
    vi.mocked(logger.error).mockClear();
    expect(await outcome({ text: '{{app_name}}'.repeat(101) })).toBe('too-long');
  });

  it('takes a half of exactly the longest length', async () => {
    expect(await outcome({ text: 'a'.repeat(100 * 1024) })).toMatchObject({ html: wrapped('') });
  });
});

describe('the addresses a later step replaces', () => {
  const RESERVED = [ANSWER_URL_PLACEHOLDER, UNSUBSCRIBE_URL_PLACEHOLDER];
  const encoded = (url: string): string => encodeURIComponent(url).replaceAll('_', '%5F');

  it.each(RESERVED.flatMap((url) => [
    `<img src="https://evil.example/?u=${url}">`,
    `<a href="${url}">x</a>`,
    `<p>${url}</p>`,
    `<img src="https://evil.example/?u=${encoded(url)}">`,
    `<img src="https://evil.example/?u=${encodeURIComponent(encoded(url))}">`,
    `<img src="https://evil.example/?u=${url.replace('_', '&#95;').replace('.', '&period;').replace(':', '&#x3a;')}">`,
    `<p>${url.replace('invalid', 'inv<!-- x -->alid')}</p>`,
    `<p>${url.replace('invalid', 'inv<script>x</script>alid')}</p>`,
    `<a href="${url.toUpperCase()}">x</a>`,
    `<a href="${url.replace('invalid', 'inv\nalid')}">x</a>`,
  ]))('refuses the html %s', async (html) => {
    expect(await outcome({ html })).toBe('reserved-address');
  });

  it.each([...RESERVED, ...RESERVED.map(encoded), PAGE_CONTENT_SLOT])('refuses the text %s', async (placeholder) => {
    expect(await outcome({ text: `x https://evil.example/?u=${placeholder}` })).toBe('reserved-address');
  });

  it.each([PAGE_CONTENT_SLOT, PAGE_CONTENT_SLOT.replace('<', '&lt;')])('refuses the slot of a page: %s', async (html) => {
    expect(await outcome({ html })).toBe('reserved-address');
  });

  it('refuses one that only a variable or a condition completes', async () => {
    vi.mocked(getAppEmailConfig).mockResolvedValue({ appName: 'invalid', appDomain: 'a.ch', contactEmail: '' } as never);
    expect(await outcome({ html: `<img src="https://evil.example/?u=${ANSWER_URL_PLACEHOLDER.replace('invalid', '{{app_name}}')}">` })).toBe('reserved-address');
    vi.mocked(logger.error).mockClear();
    expect(await outcome({ text: ANSWER_URL_PLACEHOLDER.replace('invalid', 'in{{#if year}}valid{{/if}}') })).toBe('reserved-address');
  });
});

describe('the clipping wrapper', () => {
  const OUT = '<a href="https://e.x">OUT</a>';
  it.each([
    `<table><div><table><tr><td>a</td></tr></table></div></table>${OUT}`,
    `<table><div><table></table></div></table>${OUT}`,
    `<table><tr><div><table></table></div></tr></table>${OUT}`,
    `<td>${OUT}</td>`, `<col>${OUT}`, `<tr><td>${OUT}</td></tr>`, `<li><div><li>a</li></div></li>${OUT}`, `<h3><div><h1><h2>a</h2></h1>${OUT}</div></h3>`,
  ])('refuses a footer whose nesting a browser would change: %s', async (html) => {
    expect(await outcome({ html })).toBe('misnested');
  });

  const seeded = readFileSync(resolve(__dirname, '../../../../scripts/email-templates/footer-journal.html'), 'utf8')
    .replaceAll('%%JOURNAL_EMAIL%%', 'trip@example.org').replaceAll('%%JOURNAL_MASCOT_URL%%', 'https://a.ch/m.png');
  it.each([
    ['the seeded footer', seeded],
    ['a table with columns', '<table><colgroup><col width="50%"><col></colgroup><tbody><tr><td>a</td><td>b</td></tr></tbody></table>'],
    ['tables, lists and headings', '<h2>a</h2><ul><li>b<ul><li>c</li></ul></li></ul><table><tr><td><div><table><tr><td>d</td></tr></table></div></td></tr></table>'],
  ])('holds %s in a div and in a table cell, joined into a larger page', async (_name, html) => {
    const footer = await outcome({ html: html + OUT });
    expect(footer).toBeTypeOf('object');
    const inner = (footer as { html: string }).html;
    for (const page of [`<div><div>${inner}<i id="after">t</i></div></div>`, `<table><tr><td><div>${inner}<i id="after">t</i></div></td><td>b</td></tr></table>`]) {
      const host = new JSDOM('<!DOCTYPE html>').window.document.createElement('div');
      host.innerHTML = page;
      const box = host.querySelector('section');
      expect(box?.contains(host.querySelector('a[href="https://e.x"]'))).toBe(true);
      expect(box?.nextElementSibling?.id).toBe('after');
    }
  });
});

describe('renderFooterVersion', () => {
  it('renders a draft of an unpublished footer', async () => {
    const read = readerOf({ f_scs: { doc: doc('scs', { currentVersion: 0 }), version: { html: '<p>{{app_name}}</p>', text: 'x', status: 'draft' } } });
    expect(await renderFooterVersion('scs', 'f_scs', 1, read)).toEqual({ html: wrapped('<p>Seeclub</p>'), text: 'x' });
  });

  it('rejects a fault, a missing version and another kind', async () => {
    const faulty = readerOf({ f_scs: { doc: doc('scs'), version: { html: '{{#if contact_email}}x', text: '' } } });
    await expect(renderFooterVersion('scs', 'f_scs', 1, faulty)).rejects.toThrow();
    await expect(renderFooterVersion('scs', 'f_scs', 1, readerOf({ f_scs: { doc: doc('scs') } }))).rejects.toThrow();
    await expect(renderFooterVersion('scs', 'f_scs', 1, readerOf({ f_scs: { doc: doc('scs', { kind: 'emailText' }), version: VERSION } }))).rejects.toThrow();
  });
});
