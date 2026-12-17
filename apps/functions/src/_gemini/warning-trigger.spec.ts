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
    claim: vi.fn(async () => true),
    logActivity: vi.fn(async () => undefined),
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
    expect(d.claim).toHaveBeenCalledTimes(1);
    expect(d.claim).toHaveBeenCalledWith(expect.objectContaining({ action: 'gemini-warning' }));
  });

  it('a new 100 % warning claims the automatic block row', async () => {
    const d = deps();
    await handleUsageWritten(usage({ warnings: [w80] }), usage({ warnings: [w80, w100] }), d);
    expect(d.claim).toHaveBeenCalledTimes(1);
    expect(d.claim).toHaveBeenCalledWith(expect.objectContaining({ action: 'gemini-auto-block' }));
  });

  it('the same event delivered twice gives one mail and one activity row', async () => {
    const claimed = new Set<string>();
    const claim = vi.fn(async (item: { claimId: string }) => !claimed.has(item.claimId) && !!claimed.add(item.claimId));
    const d = deps({ claim });
    await handleUsageWritten(usage({ warnings: [w80] }), usage({ warnings: [w80, w100] }), d);
    await handleUsageWritten(usage({ warnings: [w80] }), usage({ warnings: [w80, w100] }), d);
    expect(d.send).toHaveBeenCalledTimes(2); // two recipients, once
    expect(d.logActivity).toHaveBeenCalledTimes(1);
  });

  it('an activity row that exists under any id does not matter: only the claim decides', async () => {
    const d = deps(); // claim free; nothing reads activities
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(d.send).toHaveBeenCalledTimes(2);
  });

  it('a failed activity write is logged and the mail still goes out', async () => {
    const d = deps({ logActivity: vi.fn(async () => { throw new Error('unavailable'); }) });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(error).toHaveBeenCalled();
    expect(d.send).toHaveBeenCalledTimes(2);
  });

  it('writes the activity row only after the claim, and none when it was claimed before', async () => {
    const d = deps({ claim: vi.fn(async () => false) });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(d.logActivity).not.toHaveBeenCalled();
  });

  it('two events with different limits both mail', async () => {
    const claimed = new Set<string>();
    const claim = vi.fn(async (item: { claimId: string }) => !claimed.has(item.claimId) && !!claimed.add(item.claimId));
    const d = deps({ claim });
    const raised = { percent: 100 as const, limitChf: 40, at: '20261218000000' };
    await handleUsageWritten(usage(), usage({ warnings: [w100] }), d);
    await handleUsageWritten(usage({ warnings: [w100] }), usage({ warnings: [w100, raised] }), d);
    expect(d.send).toHaveBeenCalledTimes(4);
  });

  it('an error of the claim other than "exists" is logged, the row is written and the mail still goes out', async () => {
    const d = deps({ claim: vi.fn(async () => { throw new Error('unavailable'); }) });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(error).toHaveBeenCalled();
    expect(d.logActivity).toHaveBeenCalledTimes(1);
    expect(d.send).toHaveBeenCalledTimes(2);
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

  it('still claims and writes the automatic block row when nobody can be mailed', async () => {
    const d = deps({ recipients: vi.fn(async () => []) });
    await handleUsageWritten(usage(), usage({ warnings: [w100] }), d);
    expect(d.claim).toHaveBeenCalledTimes(1);
    expect(d.logActivity).toHaveBeenCalledTimes(1);
  });

  it('reads no recipients when everything was claimed before', async () => {
    const d = deps({ claim: vi.fn(async () => false) });
    await handleUsageWritten(usage(), usage({ warnings: [w80] }), d);
    expect(d.recipients).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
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
