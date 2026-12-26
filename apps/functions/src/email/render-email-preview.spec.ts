import { logger } from 'firebase-functions/v2';
import type { HttpsError } from 'firebase-functions/v2/https';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The callable is driven with `.run(req)`; only its edges are replaced.
const state = vi.hoisted(() => ({
  user: undefined as Record<string, unknown> | undefined,
  composed: [] as unknown[][],
  groups: {} as Record<string, Record<string, unknown>>,
  pageAsked: [] as unknown[][],
  templates: {} as Record<string, unknown>,
  configDown: false,
  /** The first read of a call works, every later one fails. */
  versionReadDown: false,
  reads: 0,
}));

vi.mock('./template-reader', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./template-reader')>();
  return { ...actual, firestoreTemplateReader: async (okey: string) => {
    if (++state.reads > 1 && state.versionReadDown) throw new Error('firestore down');
    return state.templates[okey] ?? {};
  } };
});
vi.mock('../auth/email-templates', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../auth/email-templates')>();
  return { ...actual, getAppEmailConfig: async () => {
    if (state.configDown) throw new Error('config down');
    return { appName: 'Seeclub', appDomain: 'app.example.org', contactEmail: 'info@example.org' };
  } };
});

vi.mock('firebase-admin/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase-admin/firestore')>();
  return { ...actual, getFirestore: () => ({
    collection: (name: string) => ({ doc: (id: string) => ({ get: async () => {
      const doc = name === 'groups' ? state.groups[id] : state.user;
      return { exists: !!doc, data: () => doc };
    } }) }),
  }) };
});
vi.mock('./mailing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./mailing')>();
  return { ...actual, mailPageContent: async (...args: unknown[]) => { state.pageAsked.push(args); return { html: '<p>Inhalt</p>' }; } };
});
vi.mock('@okr/shared-util-functions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@okr/shared-util-functions')>();
  return { ...actual, checkAppCheckToken: () => undefined, checkRoles: async () => undefined };
});
vi.mock('./render-email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./render-email')>();
  return {
    ...actual,
    composeBody: async (...args: unknown[]) => {
      state.composed.push(args);
      return { subject: '', html: '<div>x</div>', text: 'x' };
    },
  };
});

import { mayPreviewTemplate, parseSampleData, renderEmailPreview } from './render-email-preview';

const req = (data: Record<string, unknown>) => ({ auth: { uid: 'u1' }, app: {}, data }) as never;

describe('renderEmailPreview: the tenant', () => {
  beforeEach(() => { state.composed = []; state.user = undefined; });

  it('renders for the app the send uses, not for the first tenant of the caller', async () => {
    state.user = { tenants: ['scs', 'gss'] };
    await renderEmailPreview.run(req({ appId: 'gss', body: '<p>x</p>' }));
    expect(state.composed[0][0]).toBe('gss');
  });

  it('refuses an app the caller may not send for', async () => {
    state.user = { tenants: ['scs'] };
    await expect(renderEmailPreview.run(req({ appId: 'p13', body: '<p>x</p>' }))).rejects.toMatchObject({ code: 'permission-denied' });
    expect(state.composed).toHaveLength(0);
  });

  it('refuses a call without an app', async () => {
    state.user = { tenants: ['scs'] };
    await expect(renderEmailPreview.run(req({ body: '<p>x</p>' }))).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(renderEmailPreview.run(req({ appId: 5, body: '<p>x</p>' }))).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('renderEmailPreview of a mail page', () => {
  beforeEach(() => {
    state.composed = [];
    state.pageAsked = [];
    state.user = { tenants: ['scs'] };
    state.groups = { nl: { kind: 'newsletter', tenants: ['scs'] }, g1: { kind: 'group', tenants: ['scs'] }, foreign: { kind: 'newsletter', tenants: ['p13'] } };
  });
  const preview = async (data: Record<string, unknown>): Promise<{ body: string; layout: string; attachmentName?: string }> => {
    await renderEmailPreview.run(req({ appId: 'scs', pageKey: 'pg1', ...data }));
    return state.composed[state.composed.length - 1][1] as { body: string; layout: string; attachmentName?: string };
  };
  const parts = (body: string): boolean[] => ['Im Browser ansehen', 'An- oder abmelden', 'Newsletter abbestellen'].map((s) => body.includes(s));

  it('is the content alone for an old client, as before', async () => {
    expect(await preview({ layout: 'plain', attachmentName: 'a.pdf' })).toEqual({ body: '<p>Inhalt</p>', layout: 'plain', attachmentName: 'a.pdf' });
    expect(state.pageAsked).toEqual([['scs', 'pg1', 'u1', 'plain']]);
  });

  it('shows the events of an old client too', async () => {
    const { body } = await preview({ answerEvents: [{ name: 'GV', when: '01.12.2026' }, 'x', null] });
    expect(parts(body)).toEqual([false, true, false]);
    expect(body).toContain('01.12.2026 · GV');
  });

  it('shows the unsubscribe line and the web link of a newsletter', async () => {
    expect(parts((await preview({ groupKey: 'nl' })).body)).toEqual([true, false, true]);
    expect(parts((await preview({ groupKey: 'nl', webVersion: false })).body)).toEqual([false, false, true]);
  });

  it('shows neither for another group, another tenant\'s newsletter or a group that is no key', async () => {
    state.groups['a/b'] = { kind: 'newsletter', tenants: ['scs'] };            // what a path, not a key, would lead to
    for (const groupKey of ['g1', 'foreign', 'none', '', 'a/b', 7]) expect(parts((await preview({ groupKey })).body), String(groupKey)).toEqual([false, false, false]);
  });

  it('shows the web link that was asked for, with a real choice only', async () => {
    expect(parts((await preview({ webVersion: true })).body)).toEqual([true, false, false]);
    expect(parts((await preview({ webVersion: 'yes' })).body)).toEqual([false, false, false]);
  });

  it('leads nowhere', async () => {
    const { body } = await preview({ groupKey: 'nl', answerEvents: [{ name: 'GV', when: 'x' }] });
    expect([...body.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(['#', '#', '#']);
  });
});

describe('renderEmailPreview of a footer', () => {
  const footer = (tenant: string) => ({ doc: { kind: 'footer', tenants: [tenant], currentVersion: 0 }, version: { html: '<p>{{app_name}}</p>', text: '{{app_name}}', status: 'draft' } });
  beforeEach(() => {
    state.user = { tenants: ['scs'] };
    state.templates = { f_scs: footer('scs'), f_p13: footer('p13') };
    state.configDown = false;
    state.versionReadDown = false;
    state.reads = 0;
  });
  const draft = (html: string) => ({ ...footer('scs'), version: { html, text: '', status: 'draft' } });
  const previewOf = () => renderEmailPreview.run(req({ appId: 'scs', templateKey: 'f_scs', version: 1 }));

  it.each([
    ['a parse error', '<p>anna@example.org</p>\n\n{{#if a}}anna@example.org', 'Parse error on line 3', { reason: 'render-failed', line: 3 }],
    ['a lexical error', '{{anna@example.org', expect.stringMatching(/^(Parse|Lexical) error on line 1$/), { reason: 'render-failed', line: 1 }],
    ['a fault without a line', '{{#if anna}}x{{/unless}}', 'Die Fusszeile enthält einen Fehler.', { reason: 'render-failed' }],
    ['a partial', '{{> anna}}', 'In der Fusszeile sind nur einfache Platzhalter und Bedingungen erlaubt.', { reason: 'not-plain' }],
    ['a loop', '{{#each @root}}anna@example.org{{/each}}', 'In der Fusszeile sind nur einfache Platzhalter und Bedingungen erlaubt.', { reason: 'not-plain' }],
    ['a long half', 'anna@example.org'.repeat(7000), 'Die Fusszeile ist zu lang.', { reason: 'too-long' }],
    ['a reserved address', '<img src="https://evil.example/?u=https://answer.invalid/__OKR_ANSWER_URL__">', 'Die Fusszeile enthält eine Adresse, die dem Versand vorbehalten ist.', { reason: 'reserved-address' }],
    ['a stray cell', '<td>anna@example.org</td>', 'In der Fusszeile sind Tabellen, Listen oder Titel falsch verschachtelt.', { reason: 'misnested' }],
  ])('answers %s with failed-precondition and no source', async (_name, html, message, details) => {
    state.templates['f_scs'] = draft(html);
    const error = await previewOf().then(() => undefined, (e: unknown) => e as HttpsError);
    expect(error).toMatchObject({ code: 'failed-precondition', message });
    // Strictly: the client gets the cause and the line, and nothing of the footer.
    expect(error?.details).toStrictEqual(details);
  });

  it('answers anything that is not the footer\'s fault with internal', async () => {
    state.configDown = true;
    await expect(previewOf()).rejects.toMatchObject({ code: 'internal', message: 'Die Vorschau konnte nicht aufgebaut werden.' });
  });

  it('answers a failed read of the version with internal', async () => {
    state.versionReadDown = true;
    await expect(previewOf()).rejects.toMatchObject({ code: 'internal', message: 'Die Vorschau konnte nicht aufgebaut werden.' });
    expect(state.reads).toBe(2);
  });

  it('shows a layout draft with its chosen footer, and only with one the tenant may use', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const layout = (footerKey: string) => ({ doc: { kind: 'emailLayout', tenants: ['scs'], currentVersion: 0, footerKey }, version: { html: '{{{content}}}[{{{footer}}}]', text: '{{{content}}}[{{{footer}}}]', status: 'draft' } });
    const published = (tenant: string) => ({ doc: { kind: 'footer', tenants: [tenant], currentVersion: 1 }, version: { html: '<p>{{app_name}}</p>', text: '{{app_name}}', status: 'published' } });
    state.templates = { l_scs: layout('f_scs'), l2_scs: layout('f_p13'), f_scs: published('scs'), f_p13: published('p13') };
    const shown = async (templateKey: string) => (await renderEmailPreview.run(req({ appId: 'scs', templateKey, version: 1 }))) as { html: string; text: string };
    expect((await shown('l_scs')).html).toContain('[<section style="overflow:hidden"><p>Seeclub</p></section>]');
    expect((await shown('l_scs')).text).toContain('[Seeclub]');
    expect((await shown('l2_scs')).html).toContain('[]');
    error.mockRestore();
  });

  it('keeps the generic failed-precondition for a faulty email text', async () => {
    state.templates['t_scs'] = { doc: { kind: 'emailText', tenants: ['scs'], currentVersion: 0 }, version: { html: '{{#if a}}', text: '', subject: '', status: 'draft' } };
    state.templates['email-layout_scs'] = { doc: { kind: 'emailLayout', tenants: ['scs'], currentVersion: 1 }, version: { html: '{{{content}}}', text: '{{{content}}}', status: 'published' } };
    await expect(renderEmailPreview.run(req({ appId: 'scs', templateKey: 't_scs', version: 1 }))).rejects
      .toMatchObject({ code: 'failed-precondition', message: 'Die Vorschau konnte nicht aufgebaut werden.' });
  });

  it('shows a draft footer alone, without a subject', async () => {
    expect(await renderEmailPreview.run(req({ appId: 'scs', templateKey: 'f_scs', version: 1 }))).toEqual({ subject: '', html: '<section style="overflow:hidden"><p>Seeclub</p></section>', text: 'Seeclub' });
  });

  it('logs no source of a faulty draft', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    state.templates['f_scs'] = { ...footer('scs'), version: { html: '<p>anna@example.org</p>{{#if a}}anna@example.org', text: '', status: 'draft' } };
    await expect(renderEmailPreview.run(req({ appId: 'scs', templateKey: 'f_scs', version: 1 }))).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain('anna@');
    error.mockRestore();
  });

  it('refuses a foreign one', async () => {
    await expect(renderEmailPreview.run(req({ appId: 'scs', templateKey: 'f_p13', version: 1 }))).rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('parseSampleData', () => {
  it('returns {} for invalid JSON', () => {
    expect(parseSampleData('{oops')).toEqual({});
    expect(parseSampleData(undefined)).toEqual({});
    expect(parseSampleData('')).toEqual({});
  });

  it('returns {} for JSON that is not an object', () => {
    expect(parseSampleData('[1,2]')).toEqual({});
    expect(parseSampleData('null')).toEqual({});
    expect(parseSampleData('"x"')).toEqual({});
  });

  it('keeps strings, numbers and booleans as strings and drops nested values', () => {
    expect(parseSampleData('{"url":"https://a.ch","n":3,"b":true,"o":{"x":1},"a":[1],"z":null}')).toEqual({ url: 'https://a.ch', n: '3', b: 'true' });
  });
});

describe('mayPreviewTemplate', () => {
  it('lets a tenant preview its own template and a system one', () => {
    expect(mayPreviewTemplate({ tenants: ['scs'] }, 'scs')).toBe(true);
    expect(mayPreviewTemplate({ tenants: ['system'] }, 'scs')).toBe(true);
  });
  it('refuses another tenant and a missing doc', () => {
    expect(mayPreviewTemplate({ tenants: ['p13'] }, 'scs')).toBe(false);
    expect(mayPreviewTemplate({}, 'scs')).toBe(false);
    expect(mayPreviewTemplate(undefined, 'scs')).toBe(false);
  });
});
