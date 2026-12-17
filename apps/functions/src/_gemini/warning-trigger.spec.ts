import { GeminiControlDoc, GeminiUsageDoc } from '@okr/shared-models';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { error, warn } = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: { error, warn, info: vi.fn() } }));
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_o: unknown, h: unknown) => h }));
vi.mock('../uhu/shared', () => ({ MAIL_SECRETS: [], REGION: 'europe-west6' }));
vi.mock('../marketplace/mail', () => ({ mailContext: vi.fn(), sendMarketplaceMail: vi.fn() }));
vi.mock('../workflow/firestore-deps', () => ({ createFirestoreDeps: vi.fn() }));

import { WarningDeps, handleUsageWritten } from './warning-trigger';

const control: Partial<GeminiControlDoc> = { budgetChf: 20, usdChf: 1 };
const usage = (over: Partial<GeminiUsageDoc> = {}): GeminiUsageDoc => ({
  month: '2026-12', costUsd: 16.2, cells: {}, indexedDocuments: 0, warnings: [], refusedDays: [], unpricedModels: [], ...over,
});
const w80 = { percent: 80 as const, limitChf: 20, at: '20261217101500' };
const w100 = { percent: 100 as const, limitChf: 20, at: '20261217101500' };

function deps(over: Partial<WarningDeps> = {}): WarningDeps {
  return {
    control: vi.fn(async () => control),
    pageUrl: vi.fn(async () => 'https://app.bka.example/aoc/gemini'),
    recipients: vi.fn(async () => ['a@example.org', 'b@example.org']),
    send: vi.fn(async () => true),
    logAutoBlock: vi.fn(async () => undefined),
    ...over,
  };
}

beforeEach(() => vi.clearAllMocks());

describe('handleUsageWritten', () => {
  it('ends at once for an ordinary call, without reading anything', async () => {
    const d = deps();
    await handleUsageWritten(usage(), usage({ costUsd: 17 }), d);
    expect(d.control).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
  });

  it('ends for a deleted document', async () => {
    const d = deps();
    await handleUsageWritten(usage(), undefined, d);
    expect(d.send).not.toHaveBeenCalled();
  });

  it('mails every recipient once for a new warning', async () => {
    const d = deps();
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(d.send).toHaveBeenCalledTimes(2);
    expect(d.logAutoBlock).not.toHaveBeenCalled();
  });

  it('a new 100 % warning also writes the automatic block row', async () => {
    const d = deps();
    await handleUsageWritten(usage({ warnings: [w80] }), usage({ warnings: [w80, w100] }), d);
    expect(d.logAutoBlock).toHaveBeenCalledTimes(1);
  });

  it('one failed or throwing recipient does not stop the others', async () => {
    const send = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('boom a@example.org')).mockResolvedValue(true);
    const d = deps({ recipients: vi.fn(async () => ['a@example.org', 'b@example.org', 'c@example.org']), send });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(send).toHaveBeenCalledTimes(3);
    expect(error).toHaveBeenCalled();
  });

  it('logs an error, not silence, when there is nobody to mail', async () => {
    const d = deps({ recipients: vi.fn(async () => []) });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(d.send).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });

  it('still writes the automatic block row when nobody can be mailed', async () => {
    const d = deps({ recipients: vi.fn(async () => []) });
    await handleUsageWritten(usage(), usage({ warnings: [w100] }), d);
    expect(d.logAutoBlock).toHaveBeenCalledTimes(1);
  });

  it('never logs an address', async () => {
    const d = deps({ send: vi.fn(async () => { throw new Error('rejected a@example.org'); }) });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(JSON.stringify([...error.mock.calls, ...warn.mock.calls])).not.toContain('@example.org');
  });

  it('a failing recipient lookup is logged and does not throw', async () => {
    const d = deps({ recipients: vi.fn(async () => { throw new Error('read failed'); }) });
    await expect(handleUsageWritten(usage(), usage({ warnings: [w80] }), d)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
