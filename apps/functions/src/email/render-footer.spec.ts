import { JSDOM } from 'jsdom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../auth/email-templates', () => ({ getAppEmailConfig: vi.fn() }));
vi.mock('../srv/sentry', () => ({ reportToSentry: vi.fn(async () => undefined) }));
vi.mock('firebase-functions/v2', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));

import { logger } from 'firebase-functions/v2';
import { getAppEmailConfig } from '../auth/email-templates';
import { reportToSentry } from '../srv/sentry';
import { renderFooter, renderFooterVersion } from './render-footer';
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
  vi.mocked(getAppEmailConfig).mockResolvedValue(config('a&b@example.org'));
  vi.mocked(reportToSentry).mockResolvedValue(undefined);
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
    expect(reportToSentry).toHaveBeenCalledWith(expect.objectContaining({ tags: { appId: 'scs', footerKey: 'f_scs' }, fingerprint: ['footer-template', 'f_scs'] }));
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

describe('the clipping wrapper', () => {
  const OUT = '<a href="https://e.x">OUT</a>';
  // Each is well-formed for the sanitiser, and each closes a wrapping <div> in a browser (foster parenting).
  it.each([
    `<table><div><table><tr><td>a</td></tr></table></div></table>${OUT}`,
    `<table><div><table></table></div></table>${OUT}`,
    `<table><tr><div><table></table></div></tr></table>${OUT}`,
  ])('keeps everything inside itself in a parsed page: %s', async (html) => {
    const read = readerOf({ f_scs: { doc: doc('scs'), version: { status: 'published', html, text: '' } } });
    const host = new JSDOM('<!DOCTYPE html>').window.document.createElement('div');
    host.innerHTML = `${(await renderFooter('scs', 'f_scs', read))?.html}<span id="after">t</span>`;
    const wrapper = host.firstElementChild;
    const link = host.querySelector('a[href="https://e.x"]');
    expect(wrapper?.tagName).toBe('SECTION');
    expect(link).not.toBeNull();
    expect(wrapper?.contains(link)).toBe(true);
    expect(host.querySelector('#after')?.parentElement).toBe(host);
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
