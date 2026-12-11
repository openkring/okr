import { describe, expect, it, vi } from 'vitest';
import { HttpsError } from 'firebase-functions/v2/https';

vi.mock('../email/mailing-letters', () => ({ countLetterPages: vi.fn(), postalOf: vi.fn() }));
vi.mock('../calendar/mail', () => ({ eventWhen: vi.fn() }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }));

import { resolveAttachmentBytes } from '../email/mailing';
import type { MailContent } from '../email/mail-page/mail-content';
import type { TransactionProduct } from '@okr/business-metering-util';
import { makeCreditPort } from './credit-port';
import { draftHashOf, QUOTE_TTL_MS, quoteMailingLettersCore, quoteWithCaller, type QuoteCallableEnv, signQuote, verifyQuote, type QuoteDeps, type QuoteInput, type QuotePayload } from './quote';

const OPTIONS = { deliveryProduct: 'cheap', printSpectrum: 'grayscale', printMode: 'simplex' } as const;
const ADMIN = { roles: { memberAdmin: true }, tenants: ['scs'] };

function setup(countries: (string | undefined)[], pagesPerLetter = 2, balance = 10_000) {
  const quoteTransaction = vi.fn((_p: TransactionProduct, units: number, pages: number) => ({ total: units * 120 + pages * 30, perUnit: 120, perPage: 30 }));
  const port = makeCreditPort({
    quoteTransaction, readBalance: async () => balance,
    deductCredit: vi.fn(), reverseCredit: vi.fn(),
  });
  const countLetterPages = vi.fn(async () => pagesPerLetter);
  const deps: QuoteDeps = { port, secret: 's3cret', now: 1_000_000, countLetterPages, readCountryCodes: async () => countries };
  const input: QuoteInput = {
    tenantId: 'scs', subject: 'S', body: 'B', attachments: [], letterQrCodes: false, caleventKeys: [],
    postKeys: countries.map((_, i) => `p${i}`), options: OPTIONS,
  };
  return { deps, input, quoteTransaction, countLetterPages };
}

describe('quoteMailingLettersCore', () => {
  it('counts Swiss, abroad and missing separately', async () => {
    const { deps, input } = setup(['CH', 'CH', '', 'DE', undefined]);
    const q = await quoteMailingLettersCore(deps, input, ADMIN);
    expect([q.letters, q.abroad, q.missing]).toEqual([3, 1, 1]);
  });

  it('prices letters x pages through the port', async () => {
    const { deps, input, quoteTransaction } = setup(['CH', 'CH', 'CH', 'DE']);
    const q = await quoteMailingLettersCore(deps, input, ADMIN);
    expect(quoteTransaction).toHaveBeenCalledWith('pingen-letter-b', 3, 6);
    expect([q.pagesPerLetter, q.pages, q.total, q.perUnit, q.perPage]).toEqual([2, 6, 540, 120, 30]);
  });

  it('sufficient is false below the total', async () => {
    const low = await quoteMailingLettersCore(...(() => { const s = setup(['CH', 'CH', 'CH'], 2, 539); return [s.deps, s.input, ADMIN] as const; })());
    expect([low.sufficient, low.balance]).toEqual([false, 539]);
    const ok = await quoteMailingLettersCore(...(() => { const s = setup(['CH', 'CH', 'CH'], 2, 540); return [s.deps, s.input, ADMIN] as const; })());
    expect(ok.sufficient).toBe(true);
  });

  it('renders nothing and prices nothing without a Swiss letter', async () => {
    const { deps, input, countLetterPages, quoteTransaction } = setup(['DE', undefined]);
    const q = await quoteMailingLettersCore(deps, input, ADMIN);
    expect([q.letters, q.pages, q.total, q.sufficient, q.perUnit, q.perPage]).toEqual([0, 0, 0, true, 0, 0]);
    expect(countLetterPages).not.toHaveBeenCalled();
    expect(quoteTransaction).not.toHaveBeenCalled();
  });

  it('refuses a group admin and a caller of another tenant', async () => {
    const { deps, input } = setup(['CH']);
    await expect(quoteMailingLettersCore(deps, input, { roles: { groupAdmin: true }, tenants: ['scs'] })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(quoteMailingLettersCore(deps, input, { roles: { memberAdmin: true }, tenants: ['other'] })).rejects.toBeInstanceOf(HttpsError);
  });

  it('the token belongs to the quoted letters and recipients', async () => {
    const { deps, input } = setup(['CH', 'CH']);
    const q = await quoteMailingLettersCore(deps, input, ADMIN);
    const again = await quoteMailingLettersCore(deps, input, ADMIN);
    expect(again.token).toBe(q.token);
    const changed = await quoteMailingLettersCore(deps, { ...input, body: 'other' }, ADMIN);
    expect(changed.token).not.toBe(q.token);
  });
});

describe('signQuote / verifyQuote', () => {
  const payload: QuotePayload = { iat: 1000, tenantId: 'scs', draftHash: 'h', recipients: ['b', 'a'], options: OPTIONS, letters: 2, pages: 4, total: 360 };

  it('token verifies for the same payload, whatever the recipient order', () => {
    const token = signQuote(payload, 'k');
    expect(verifyQuote(token, payload, 'k', 1000)).toBe(true);
    expect(verifyQuote(token, { ...payload, recipients: ['a', 'b'] }, 'k', 1000)).toBe(true);
  });

  it('is order- and duplicate-insensitive', () => {
    const token = signQuote(payload, 'k');
    expect(verifyQuote(token, { ...payload, recipients: ['a', 'b', 'a', 'b'] }, 'k', 1000)).toBe(true);
  });

  it('expires after 30 minutes, to the millisecond', () => {
    const token = signQuote(payload, 'k');
    expect(verifyQuote(token, payload, 'k', 1000 + QUOTE_TTL_MS)).toBe(true);
    expect(verifyQuote(token, payload, 'k', 1000 + QUOTE_TTL_MS + 1)).toBe(false);
    expect(verifyQuote(token, payload, 'k', 999)).toBe(false);   // from the future
  });

  it('fails when one recipient, the price or the secret changes', () => {
    const token = signQuote(payload, 'k');
    expect(verifyQuote(token, { ...payload, recipients: ['a', 'c'] }, 'k', 1000)).toBe(false);
    expect(verifyQuote(token, { ...payload, total: 361 }, 'k', 1000)).toBe(false);
    expect(verifyQuote(token, payload, 'other', 1000)).toBe(false);
    expect(verifyQuote('short', payload, 'k', 1000)).toBe(false);
  });
});

describe('makeCreditPort', () => {
  it('maps the 1.149 contract', async () => {
    const reverseCredit = vi.fn(async () => ({ amount: 150, balanceAfter: 1, duplicate: false }));
    const deductCredit = vi.fn(async () => ({ entryId: 'e1', balanceAfter: 5 }));
    const port = makeCreditPort({ quoteTransaction: vi.fn(), readBalance: vi.fn(), deductCredit, reverseCredit });
    await port.deduct('scs', { letters: 3, pages: 6, delivery: 'cheap', reference: 'r', actor: 'u' });
    expect(deductCredit).toHaveBeenCalledWith('scs', { product: 'pingen-letter-b', units: 3, pages: 6, reference: 'r', actor: 'u' });
    await port.deduct('scs', { letters: 1, pages: 1, delivery: 'bulk', reference: 'r2', actor: 'u' });
    expect(deductCredit).toHaveBeenLastCalledWith('scs', { product: 'pingen-letter-b2', units: 1, pages: 1, reference: 'r2', actor: 'u' });
    await port.deduct('scs', { letters: 1, pages: 1, delivery: 'fast', reference: 'r3', actor: 'u' });
    expect(deductCredit).toHaveBeenLastCalledWith('scs', { product: 'pingen-letter-a', units: 1, pages: 1, reference: 'r3', actor: 'u' });
    expect(await port.reverseShare('scs', 'e1', { units: 1, pages: 2 }, 'k', 'why')).toEqual({ amount: 150, duplicate: false });
    expect(reverseCredit).toHaveBeenCalledWith('scs', 'e1', 'why', { units: 1, pages: 2 }, 'k');
  });
});

describe('attachments', () => {
  it('refuses a storagePath outside the tenant', async () => {
    const read = vi.fn();
    await expect(resolveAttachmentBytes({ storagePath: 'generated-docs/other/x.pdf' }, 'scs', read)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(resolveAttachmentBytes({ storagePath: 'generated-docs/scs/../other/x.pdf' }, 'scs', read)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(read).not.toHaveBeenCalled();
  });

  it('reads a tenant document and inline attachments into memory', async () => {
    const read = vi.fn(async () => ({ content: Buffer.from('doc'), contentType: 'application/pdf' }));
    const got = await resolveAttachmentBytes({ storagePath: 'generated-docs/scs/x.pdf', filename: 'x.pdf', extraAttachments: [{ filename: 'y.txt', contentBase64: Buffer.from('hi').toString('base64') }] }, 'scs', read);
    expect(got.map((a) => [a.filename, a.content.toString(), a.contentType])).toEqual([['x.pdf', 'doc', 'application/pdf'], ['y.txt', 'hi', 'application/octet-stream']]);
  });

  it('hash changes when an attachment\'s contentType changes', () => {
    const base = { subject: 'S', body: 'B', letterQrCodes: false, caleventKeys: [] };
    const att = (t: string) => [{ filename: 'a', contentType: t, content: Buffer.from('x') }];
    expect(draftHashOf({ ...base, attachments: att('application/pdf') })).not.toBe(draftHashOf({ ...base, attachments: att('application/octet-stream') }));
  });

  it('hash changes when an attachment\'s bytes change', () => {
    const base = { subject: 'S', body: 'B', letterQrCodes: false, caleventKeys: [] };
    const att = (c: string) => [{ filename: 'a.pdf', contentType: 'application/pdf', content: Buffer.from(c) }];
    expect(draftHashOf({ ...base, attachments: att('one') })).toBe(draftHashOf({ ...base, attachments: att('one') }));
    expect(draftHashOf({ ...base, attachments: att('one') })).not.toBe(draftHashOf({ ...base, attachments: att('two') }));
  });
});

describe('quoteWithCaller', () => {
  function env(over: Partial<QuoteCallableEnv> = {}) {
    const readDocument = vi.fn(async () => ({ content: Buffer.from('x'), contentType: 'application/pdf' }));
    const e: QuoteCallableEnv = {
      getPort: () => setup(['CH']).deps.port, secret: 'k', now: 5000, readDocument, hasCreditAccount: async () => true,
      readCountryCodes: async () => ['CH'], answerEventsOf: async () => [], renderPages: async () => 1, ...over,
    };
    return { e, readDocument };
  }
  const data = { tenantId: 'scs', subject: 'S', body: 'B', postKeys: ['p0'] };
  const unbound = (): never => { throw new HttpsError('unavailable', 'credit not configured'); };

  it('a caller who may not post (a group admin) gets pingenAvailable false, not an error, and nothing is read', async () => {
    const hasCreditAccount = vi.fn(async () => true);
    const { e, readDocument } = env({ getPort: unbound, hasCreditAccount });
    expect(await quoteWithCaller(e, { ...data, storagePath: 'generated-docs/scs/x.pdf' }, { roles: { groupAdmin: true }, tenants: ['scs'] })).toEqual({ pingenAvailable: false });
    expect(await quoteWithCaller(e, data, { roles: { memberAdmin: true }, tenants: ['other'] })).toEqual({ pingenAvailable: false });
    expect(readDocument).not.toHaveBeenCalled();
    expect(hasCreditAccount).not.toHaveBeenCalled();
  });

  it('a tenant without a credit account gets pingenAvailable false, not an error, before the port or any read', async () => {
    const getPort = vi.fn(unbound);
    const { e, readDocument } = env({ getPort, hasCreditAccount: async () => false });
    expect(await quoteWithCaller(e, { ...data, storagePath: 'generated-docs/scs/x.pdf' }, ADMIN)).toEqual({ pingenAvailable: false });
    expect(getPort).not.toHaveBeenCalled();
    expect(readDocument).not.toHaveBeenCalled();
  });

  it('an unbound port is unavailable for an authorised caller, before any attachment read', async () => {
    const { e, readDocument } = env({ getPort: unbound });
    await expect(quoteWithCaller(e, { ...data, storagePath: 'generated-docs/scs/x.pdf' }, ADMIN)).rejects.toMatchObject({ code: 'unavailable' });
    expect(readDocument).not.toHaveBeenCalled();
  });

  it('quotes for an authorised caller and returns issuedAt', async () => {
    const { e } = env();
    const q = await quoteWithCaller(e, data, ADMIN);
    expect(q.pingenAvailable).toBe(true);
    if (!q.pingenAvailable) return;
    expect([q.letters, q.issuedAt]).toEqual([1, 5000]);
  });

  it.each([
    ['extraAttachments not a list', { ...data, extraAttachments: 'x' }],
    ['storagePath not a string', { ...data, storagePath: 5 }],
    ['filename not a string', { ...data, filename: {} }],
    ['tenantId missing', { ...data, tenantId: '' }],
    ['postKeys not a list', { ...data, postKeys: 'p0' }],
  ])('invalid input: %s', async (_name, bad) => {
    await expect(quoteWithCaller(env().e, bad, ADMIN)).rejects.toMatchObject({ code: 'invalid-argument' });
  });
});

describe('quoteWithCaller for a mail page (1.172)', () => {
  const page = { tenantId: 'scs', subject: 'S', pageKey: 'pg1', postKeys: ['p0'] };
  function env(renderPage = vi.fn(async (): Promise<MailContent> => ({ html: '<p>PAGE</p>' }))) {
    const renderPages = vi.fn(async () => 1);
    const e: QuoteCallableEnv = {
      getPort: () => setup(['CH']).deps.port, secret: 'k', now: 5000, hasCreditAccount: async () => true,
      readCountryCodes: async () => ['CH'], answerEventsOf: async () => [], renderPages, renderPage,
    };
    return { e, renderPage, renderPages };
  }

  it('prices the rendered page, not a body, and needs no body', async () => {
    const { e, renderPage, renderPages } = env();
    const q = await quoteWithCaller(e, page, ADMIN, 'u1');
    expect(q.pingenAvailable).toBe(true);
    expect(renderPage).toHaveBeenCalledWith('scs', 'pg1', 'u1');
    expect(renderPages).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('PAGE') }));
  });

  it('prices what the letters print when the page has blocks', async () => {
    const { e, renderPages } = env(vi.fn(async () => ({ html: '<p>MAIL</p>', letterHtml: '<p>LETTER</p>', notice: [] })));
    await quoteWithCaller(e, page, ADMIN, 'u1');
    expect(renderPages).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('LETTER') }));
    expect(renderPages).not.toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('MAIL') }));
  });

  it('the page wins over a body the client also sends', async () => {
    const { e, renderPages } = env();
    await quoteWithCaller(e, { ...page, body: 'OLD' }, ADMIN, 'u1');
    expect(renderPages).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('PAGE') }));
  });

  it('a request with neither body nor pageKey is invalid', async () => {
    const { e } = env();
    await expect(quoteWithCaller(e, { tenantId: 'scs', subject: 'S', postKeys: ['p0'] }, ADMIN, 'u1')).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('a pageKey that is a path is invalid', async () => {
    const { e } = env();
    await expect(quoteWithCaller(e, { ...page, pageKey: 'a/b' }, ADMIN, 'u1')).rejects.toMatchObject({ code: 'invalid-argument' });
  });

  it('a page that cannot be sent is a refusal', async () => {
    const { e } = env(vi.fn(async () => { throw new HttpsError('failed-precondition', 'sent'); }));
    await expect(quoteWithCaller(e, page, ADMIN, 'u1')).rejects.toMatchObject({ code: 'failed-precondition' });
  });
});

describe('quoteWithCaller for a newsletter (spec 1.169)', () => {
  const data = { tenantId: 'scs', subject: 'S', body: 'B', postKeys: ['p0'], groupKey: 'nl1' };
  // the unsubscribe block pushes the letter onto a second page
  const renderPages = vi.fn(async (a: { unsubscribeUrl?: string }) => (a.unsubscribeUrl ? 2 : 1));
  const env = (isNewsletterGroup?: (t: string, g: string) => Promise<boolean>): QuoteCallableEnv => ({
    getPort: () => setup(['CH']).deps.port, secret: 'k', now: 5000, hasCreditAccount: async () => true,
    readCountryCodes: async () => ['CH'], answerEventsOf: async () => [], renderPages, ...(isNewsletterGroup ? { isNewsletterGroup } : {}),
  });

  it('counts the letter with the unsubscribe block when the server recognises the newsletter', async () => {
    renderPages.mockClear();
    const isNewsletterGroup = vi.fn(async () => true);
    const q = await quoteWithCaller(env(isNewsletterGroup), data, ADMIN);
    expect(isNewsletterGroup).toHaveBeenCalledWith('scs', 'nl1');
    if (!q.pingenAvailable) throw new Error('expected a quote');
    expect([q.pagesPerLetter, q.pages]).toEqual([2, 2]);
    const url = (renderPages.mock.calls[0] as unknown as [{ unsubscribeUrl: string }])[0].unsubscribeUrl;
    expect(new URL(url).searchParams.get('g')).toBe('nl1');
  });

  it('counts without the block for an ordinary group, and the draft hash tells the two apart', async () => {
    renderPages.mockClear();
    const q = await quoteWithCaller(env(async () => false), data, ADMIN);
    if (!q.pingenAvailable) throw new Error('expected a quote');
    expect(q.pagesPerLetter).toBe(1);
    expect(renderPages.mock.calls[0][0]).not.toHaveProperty('unsubscribeUrl');
    const base = { subject: 'S', body: 'B', letterQrCodes: false, caleventKeys: [], attachments: [] };
    expect(draftHashOf(base)).not.toBe(draftHashOf({ ...base, newsletterGroupKey: 'nl1' }));
    expect(draftHashOf(base)).toBe(draftHashOf({ ...base, newsletterGroupKey: '' }));
  });
});
