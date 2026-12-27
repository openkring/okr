import { describe, expect, it, vi } from 'vitest';
import type { Field } from '@okr/shared-models';
import type { GenerateInput } from './contract-generated.util';
import { attemptFor, callWithRetry, isContractChanged, needsContract, problemFieldLabels, requestDownload, wizardProblem } from './contract-wizard-request.util';

const error = (code: string, details?: object) => Object.assign(new Error('x'), { code: 'functions/' + code, details });
const busy = error('resource-exhausted', { retryAfterSeconds: 2 });

describe('wizardProblem', () => {
  it.each([
    ['failed-precondition', { reason: 'template-not-available' }, 'template', 'template'],
    ['failed-precondition', { reason: 'template-mismatch' }, 'mismatch', 'template'],
    ['failed-precondition', { reason: 'signed' }, 'signed', undefined],
    ['failed-precondition', { reason: 'signing' }, 'signing', undefined],
    ['failed-precondition', { reason: 'missing-email', names: ['Anna Muster'] }, 'missingEmail', 'parties'],
    ['invalid-argument', { reason: 'invalid-people', keys: ['contact'] }, 'people', 'parties'],
    ['invalid-argument', { reason: 'invalid-answers', keys: ['contract.endDate'] }, 'answers', 'details'],
    ['not-found', { reason: 'foreign-key' }, 'record', 'parties'],
    ['failed-precondition', { reason: 'no-payee-iban' }, 'noAccount', 'template'],
    ['failed-precondition', { reason: 'qr-iban-needs-reference' }, 'noAccount', 'template'],
    ['failed-precondition', { reason: 'template-archived' }, 'template', 'template'],
    ['failed-precondition', { reason: 'template-unpublished' }, 'template', 'template'],
    // a new contract has nothing else that could be gone
    ['not-found', undefined, 'template', 'template'],
    ['permission-denied', undefined, 'notAllowed', undefined],
    ['unauthenticated', undefined, 'signIn', undefined],
    ['resource-exhausted', undefined, 'busy', undefined],
    ['internal', undefined, 'unknown', undefined],
    ['unavailable', undefined, 'connection', undefined],
    ['deadline-exceeded', undefined, 'connection', undefined],
    ['invalid-argument', undefined, 'unknown', undefined],
  ])('%s %o', (code, details, kind, step) => {
    expect(wizardProblem(error(code, details), true)).toMatchObject({ kind, step });
  });

  it('tells a new contract that is already there from one that changed', () => {
    const aborted = error('aborted', { reason: 'contract-changed' });
    expect(wizardProblem(aborted, true).kind).toBe('alreadySaved');
    expect(wizardProblem(aborted, false).kind).toBe('changed');
  });

  it('keeps the keys and the names, and survives an answer it does not know', () => {
    expect(wizardProblem(error('invalid-argument', { reason: 'invalid-answers', keys: ['a', 5] }), true).keys).toEqual(['a']);
    expect(wizardProblem(error('failed-precondition', { reason: 'missing-email', names: ['Anna'] }), true).names).toEqual(['Anna']);
    expect(wizardProblem(undefined, true)).toEqual({ kind: 'unknown', step: undefined, keys: [], names: [] });
    expect(wizardProblem(error('failed-precondition', { reason: 'something-new' }), true).kind).toBe('unknown');
  });
});

describe('problemFieldLabels', () => {
  const fields = [{ key: 'coach', label: 'Trainerin' }, { key: 'topic', label: 'Thema' }, { key: 'rate', label: '' }, { key: 'budgetKey', label: 'Budget' }] as unknown as Field[];
  it('names standard fields, places and template fields once each', () => {
    const labels = { 'contract.endDate': 'Ende', signersOurs: 'Unterschrift' };
    expect(problemFieldLabels(['contract.endDate', 'coachKey', 'coach', 'topicOther', 'rate', 'budgetKey', 'signersOurs', 'gone'], fields, labels))
      .toEqual(['Ende', 'Trainerin', 'Thema', 'rate', 'Budget', 'Unterschrift']);
  });
});

describe('callWithRetry', () => {
  const always = () => true;
  it('waits and asks again while the server is busy', async () => {
    const request = vi.fn().mockRejectedValueOnce(busy).mockRejectedValueOnce(error('resource-exhausted')).mockResolvedValue('ok');
    const wait = vi.fn().mockResolvedValue(undefined);
    await expect(callWithRetry(request, always, wait)).resolves.toBe('ok');
    expect(wait.mock.calls).toEqual([[2200], [3200]]);
  });
  it('gives up after some attempts, and at once for another error', async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockRejectedValue(busy);
    await expect(callWithRetry(request, always, wait)).rejects.toBe(busy);
    expect(request).toHaveBeenCalledTimes(4);
    const refused = vi.fn().mockRejectedValue(error('internal'));
    await expect(callWithRetry(refused, always, wait)).rejects.toThrow();
    expect(refused).toHaveBeenCalledTimes(1);
  });
  it('drops the answer and the error of a request that is no longer the newest', async () => {
    const wait = vi.fn().mockResolvedValue(undefined);
    await expect(callWithRetry(() => Promise.resolve('old'), () => false, wait)).resolves.toBeUndefined();
    await expect(callWithRetry(() => Promise.reject(busy), () => false, wait)).resolves.toBeUndefined();
    expect(wait).not.toHaveBeenCalled();
    const isNewest = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const request = vi.fn().mockRejectedValue(busy);
    await expect(callWithRetry(request, isNewest, wait)).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('attemptFor', () => {
  const input = { templateKey: 't', answers: { a: 1 } } as unknown as GenerateInput;
  const changed = { ...input, answers: { a: 2 } } as GenerateInput;
  const newKey = () => 'new';
  it('keeps the file key for the first request and for a repeated one', () => {
    const first = attemptFor({ docKey: 'd1' }, input, newKey);
    expect(first.docKey).toBe('d1');
    expect(attemptFor(first, { ...input }, newKey).docKey).toBe('d1');
  });
  it('takes a new file key when the input changed after an attempt', () => {
    const first = attemptFor({ docKey: 'd1' }, input, newKey);
    const second = attemptFor(first, changed, newKey);
    expect(second.docKey).toBe('new');
    expect(attemptFor(second, changed, () => 'other').docKey).toBe('new');
  });
});

describe('requestDownload', () => {
  const input = { templateKey: 't' } as GenerateInput;
  it('asks for a new link every time, because a link expires', async () => {
    let count = 0;
    const preview = vi.fn(async () => ({ url: `link-${++count}` }));
    expect(await requestDownload(preview, input, 'pdf')).toBe('link-1');
    expect(await requestDownload(preview, input, 'pdf')).toBe('link-2');
    expect(preview).toHaveBeenLastCalledWith(input, 'pdf');
  });
  it('has no link when there is none, and passes a refusal on', async () => {
    expect(await requestDownload(async () => ({}), input, 'docx')).toBe('');
    await expect(requestDownload(async () => { throw busy; }, input, 'docx')).rejects.toBe(busy);
  });
});

describe('a refused new version', () => {
  it('stays where it is when the template is the reason: another one cannot be chosen', () => {
    const refused = error('failed-precondition', { reason: 'template-not-available' });
    expect(wizardProblem(refused, false)).toMatchObject({ kind: 'template', step: undefined });
    expect(wizardProblem(refused, true)).toMatchObject({ kind: 'template', step: 'template' });
  });
  it('says that the contract or its template is gone, unless it is one of the people', () => {
    expect(wizardProblem(error('not-found'), false)).toMatchObject({ kind: 'gone', step: undefined });
    expect(wizardProblem(error('not-found', { reason: 'foreign-key' }), false)).toMatchObject({ kind: 'record', step: 'parties' });
  });
  it('cannot use its template without an account for the payment slip', () => {
    expect(wizardProblem(error('failed-precondition', { reason: 'no-payee-iban' }), false)).toMatchObject({ kind: 'noAccount', step: undefined });
  });
  it('sends the user to the contract when saving again would be refused too', () => {
    expect((['alreadySaved', 'changed', 'signed', 'signing', 'template'] as const).map((kind) => needsContract(kind, true))).toEqual([true, true, true, true, true]);
    expect(needsContract('gone', true)).toBe(true);
    expect(needsContract('noAccount', true)).toBe(false);
    expect(needsContract('template', false)).toBe(false);
    expect(needsContract('connection', true)).toBe(false);
    expect(needsContract(undefined, true)).toBe(false);
  });
});

describe('isContractChanged', () => {
  it('knows the refusal by its reason', () => {
    expect(isContractChanged(error('aborted', { reason: 'contract-changed' }))).toBe(true);
    expect(isContractChanged(error('aborted'))).toBe(false);
    expect(isContractChanged(new Error('upload failed: 403'))).toBe(false);
    expect(isContractChanged(undefined)).toBe(false);
  });
});
