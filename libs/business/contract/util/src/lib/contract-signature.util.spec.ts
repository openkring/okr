import { describe, expect, it, vi } from 'vitest';
import { type ContractDocState, type ContractDocumentRef, ContractModel, type SigningInfo } from '@okr/shared-models';
import { newContractDocumentUploadData } from './contract-document.validations';
import type { ChainDoc } from './contract-generated.util';
import {
  hasOpenSignature, isNeutralNote, keepReplaceable, manageProblem, openSignature, replaceableDocuments, requestSignature, sendRequestState,
  type SignatureSteps, signatureOffer, signatureProblem, signedDocKeyOf, type SigningNote, signingNote, signingView,
} from './contract-signature.util';

const signing = (state: SigningInfo['state']): SigningInfo => ({ esignId: 'e1', state, startedAt: '20261227101500', startedBy: 'u1' });
const head = (over: Partial<ChainDoc> = {}): ChainDoc =>
  ({ okey: 'd2', priorVersionKey: 'd1', version: '2', mimeType: 'application/pdf', generated: {} as ChainDoc['generated'], ...over });
const contract = (docState: string): ContractModel =>
  Object.assign(new ContractModel('bkg'), { documents: [{ docKey: 'd2', role: 'contract', title: 'x', docState }] });

describe('signatureOffer', () => {
  it.each(['draft', 'final'])('offers the newest file, also a %s one', (state) => {
    expect(signatureOffer(contract(state), [head()])).toBe('send');
  });

  it('offers it again after a run that failed', () => {
    expect(signatureOffer(contract('final'), [head({ signing: signing('failed') })])).toBe('send');
  });

  it.each(['running', 'signed', 'filed'] as const)('offers nothing for a run that is %s', (state) => {
    expect(signatureOffer(contract('final'), [head({ signing: signing(state) })])).toBeUndefined();
  });

  it('offers nothing for a file that was signed on paper, or without a file', () => {
    expect(signatureOffer(contract('signed'), [head()])).toBeUndefined();
    expect(signatureOffer(contract('draft'), [])).toBeUndefined();
  });

  it('sends an uploaded file only as a PDF', () => {
    expect(signatureOffer(contract('draft'), [head({ generated: undefined })])).toBe('send');
    expect(signatureOffer(contract('draft'), [head({ generated: undefined, mimeType: 'application/msword' })])).toBe('notPdf');
  });
});

describe('openSignature', () => {
  it('is the run of the newest file while it is open', () => {
    expect(openSignature([head({ signing: signing('running') })])?.esignId).toBe('e1');
    expect(openSignature([head({ signing: signing('failed') })])).toBeUndefined();
    expect(openSignature([head(), head({ okey: 'd1', signing: signing('running') })])).toBeUndefined();
    expect(openSignature([])).toBeUndefined();
  });
});

describe('signatureProblem', () => {
  const error = (code: string, details?: object) => Object.assign(new Error('x'), { code: 'functions/' + code, details });

  it.each([
    ['failed-precondition', 'same-email', 'sameEmail'],
    ['failed-precondition', 'missing-email', 'missingEmail'],
    ['failed-precondition', 'signature-fields-missing', 'fieldsMissing'],
    ['failed-precondition', 'not-a-pdf', 'notPdf'],
    ['failed-precondition', 'signing', 'signing'],
    ['failed-precondition', 'signed', 'signed'],
    ['failed-precondition', 'parties-changed', 'partiesChanged'],
    ['failed-precondition', 'template-not-available', 'template'],
    ['failed-precondition', 'no-payee-iban', 'template'],
    ['invalid-argument', 'invalid-answers', 'entries'],
    ['not-found', 'foreign-key', 'record'],
    ['aborted', 'contract-changed', 'changed'],
    ['internal', 'send-failed', 'sendFailed'],
    ['internal', 'send-unclear', 'unclear'],
    ['unavailable', 'no-answer', 'noAnswer'],
    ['internal', 'not-withdrawn', 'notWithdrawn'],
    ['unavailable', undefined, 'connection'],
    ['deadline-exceeded', undefined, 'connection'],
    ['resource-exhausted', undefined, 'busy'],
    ['unauthenticated', undefined, 'signIn'],
    ['permission-denied', undefined, 'notAllowed'],
    ['not-found', undefined, 'gone'],
    ['internal', undefined, 'unknown'],
    ['failed-precondition', 'something-new', 'unknown'],
  ])('%s %s is %s', (code, reason, kind) => {
    expect(signatureProblem(error(code, reason ? { reason } : undefined)).kind).toBe(kind);
  });

  it('keeps the names of the people concerned', () => {
    expect(signatureProblem(error('failed-precondition', { reason: 'same-email', names: ['Anna Muster', 3, 'Beat Muster'] })).names).toEqual(['Anna Muster', 'Beat Muster']);
    expect(signatureProblem(undefined)).toEqual({ kind: 'unknown', names: [] });
  });
});

describe('manageProblem', () => {
  it.each([['unavailable', 'noAnswer'], ['deadline-exceeded', 'noAnswer'], ['permission-denied', 'notAllowed']])('%s is %s', (code, kind) => {
    expect(manageProblem(Object.assign(new Error('x'), { code: 'functions/' + code }))).toBe(kind);
  });
});

describe('signingView', () => {
  it.each([
    ['running', 'sent', ['check', 'withdraw']], ['signed', 'notFiled', ['retry']],
    ['rejected', 'rejected', []], ['withdrawn', 'withdrawn', []], ['failed', 'failed', []],
  ] as const)('%s', (state, text, actions) => {
    expect(signingView(signing(state), false)).toEqual({ text, actions });
  });
  it('says while it is unclear whether the contract was sent', () => {
    expect(signingView(signing('running'), true)).toEqual({ text: 'unclear', actions: ['check', 'withdraw'] });
    expect(signingView(signing('failed'), true)?.text).toBe('failed');
  });
  it('says nothing without a run, or once the contract is filed', () => {
    expect(signingView(undefined, false)).toBeUndefined();
    expect(signingView(signing('filed'), false)).toBeUndefined();
  });
});

describe('the files that an upload can replace', () => {
  const ref = (docKey: string, docState = 'final') => ({ docKey, role: 'contract', title: docKey, docState }) as ContractDocumentRef;
  const keys = (refs: ContractDocumentRef[], chain: ChainDoc[], docState: ContractDocState = 'final') => replaceableDocuments(refs, chain, docState).map(({ docKey }) => docKey);
  it.each(['running', 'filed'] as const)('leaves out a file that is %s', (state) => {
    for (const docState of ['final', 'signed'] as const) expect(keys([ref('d2'), ref('annex')], [head({ signing: signing(state) })], docState)).toEqual(['annex']);
  });
  it('offers one that could not be filed to a signed file only', () => {
    const chain = [head({ signing: signing('signed') })];
    expect(keys([ref('d2')], chain, 'signed')).toEqual(['d2']);
    for (const docState of ['draft', 'redline', 'final'] as const) expect(keys([ref('d2')], chain, docState)).toEqual([]);
  });
  it.each(['rejected', 'withdrawn', 'failed'] as const)('offers one whose signature is over (%s)', (state) => {
    expect(keys([ref('d2')], [head({ signing: signing(state) })])).toEqual(['d2']);
  });
  it('leaves out the signed file, also when it stands beside a newer version', () => {
    expect(signedDocKeyOf('d2')).toBe('d2_signed');
    const chain = [head({ okey: 'd3' }), head({ signing: signing('filed') })];
    expect(keys([ref('d3'), ref('d2_signed', 'signed'), ref('scan', 'signed')], chain)).toEqual(['d3', 'scan']);
  });
  it('drops the choice when it is not offered any more', () => {
    const chain = [head({ signing: signing('signed') })];
    const data = { ...newContractDocumentUploadData(), docState: 'signed' as const, priorVersionKey: 'd2' };
    expect(keepReplaceable(data, [ref('d2')], chain)).toBe(data);
    expect(keepReplaceable({ ...data, docState: 'final' }, [ref('d2')], chain).priorVersionKey).toBe('');
    const none = newContractDocumentUploadData();
    expect(keepReplaceable(none, [], [])).toBe(none);
  });
});

describe('hasOpenSignature', () => {
  it.each([['running', true], ['signed', true], ['filed', false], ['rejected', false], ['withdrawn', false], ['failed', false]] as const)('%s: %s', (state, expected) => {
    expect(hasOpenSignature([head(), head({ signing: signing(state) })])).toBe(expected);
  });
  it('is false without a run', () => { expect(hasOpenSignature([head()])).toBe(false); });
});

describe('signingNote', () => {
  it('says that the state is not known, without calling it an error', () => {
    expect(signingNote({ state: 'running', hint: 'state-unknown' })).toBe('stateUnknown');
    expect(signingNote({ state: 'signed', hint: 'file-gone' })).toBe('fileGone');
    expect(['stateUnknown', 'fileGone', 'stillOpen'].every((note) => isNeutralNote(note as SigningNote))).toBe(true);
    expect([isNeutralNote('unknown'), isNeutralNote(undefined)]).toEqual([false, false]);
  });
  it('explains why nothing has changed', () => {
    expect(signingNote({ state: 'running' })).toBe('stillOpen');
    expect(signingNote({ state: 'signed' })).toBe('unknown');
    expect(signingNote({ state: 'running', isUnclear: true })).toBeUndefined();
    expect(signingNote({ state: 'filed' })).toBeUndefined();
  });
});

describe('sendRequestState', () => {
  it('starts once the requested file is the newest one', () => {
    expect(sendRequestState('d2', [head()])).toBe('start');
  });
  it('is over when another file has replaced the requested one', () => {
    expect(sendRequestState('d1', [head(), head({ okey: 'd1' })])).toBe('replaced');
  });
  it('waits while the requested file is not there yet', () => {
    expect(sendRequestState('d3', [head()])).toBe('waiting');
    expect(sendRequestState('d3', [])).toBe('waiting');
  });
});

describe('requestSignature', () => {
  const failure = (code: string, reason?: string) => Object.assign(new Error('x'), { code: 'functions/' + code, details: reason ? { reason } : undefined });
  const prepared = { signers: [], url: 'u', fingerprint: 'f' };
  const steps = (over: Partial<SignatureSteps> = {}): SignatureSteps => ({
    prepare: vi.fn(async () => prepared), confirm: vi.fn(async () => true), start: vi.fn(async () => ({ signers: [], esignId: 'e1' })),
    onStep: vi.fn(), isHere: () => true, wait: vi.fn(async () => undefined), ...over,
  });

  it('sends what was confirmed and reads the contract again', async () => {
    const all = steps();
    expect(await requestSignature(all)).toEqual({ mustReload: true });
    expect(all.confirm).toHaveBeenCalledWith(prepared);
    expect(all.start).toHaveBeenCalledWith('f');
    expect(vi.mocked(all.onStep).mock.calls).toEqual([['preparing'], ['confirming'], ['starting']]);
  });
  it('sends nothing without a confirmation', async () => {
    const all = steps({ confirm: async () => false });
    expect(await requestSignature(all)).toEqual({ mustReload: false });
    expect(all.start).not.toHaveBeenCalled();
  });
  it('asks again only while the server is busy', async () => {
    const start = vi.fn().mockRejectedValueOnce(failure('resource-exhausted')).mockResolvedValue({ signers: [], esignId: 'e1' });
    expect(await requestSignature(steps({ start }))).toEqual({ mustReload: true });
    expect(start).toHaveBeenCalledTimes(2);
    for (const error of [failure('unavailable'), failure('internal', 'send-unclear')]) {
      const once = vi.fn().mockRejectedValue(error);
      await requestSignature(steps({ start: once }));
      expect(once).toHaveBeenCalledTimes(1);
    }
  });
  it.each([
    ['unavailable', undefined, 'connection'], ['internal', 'send-unclear', 'unclear'], ['internal', 'send-failed', 'sendFailed'],
  ])('reads the contract again after any error of the start (%s %s)', async (code, reason, kind) => {
    const start = async () => { throw failure(code, reason); };
    expect(await requestSignature(steps({ start }))).toEqual({ problem: { kind, names: [] }, mustReload: true });
  });
  it.each([
    ['failed-precondition', 'signing', 'signing', true], ['failed-precondition', 'signed', 'signed', true], ['aborted', 'contract-changed', 'changed', true],
    ['failed-precondition', 'missing-email', 'missingEmail', false], ['unavailable', undefined, 'connection', false],
  ])('after an error of the preparation (%s %s) it reads the contract again only when the page is out of date', async (code, reason, kind, mustReload) => {
    const prepare = async () => { throw failure(code, reason); };
    expect(await requestSignature(steps({ prepare }))).toEqual({ problem: { kind, names: [] }, mustReload });
  });
  it('says nothing when the user has left', async () => {
    let isHere = true;
    const start = async () => { isHere = false; throw failure('internal', 'send-failed'); };
    expect(await requestSignature(steps({ start, isHere: () => isHere }))).toEqual({ mustReload: false });
    isHere = true;
    const all = steps({ confirm: async () => { isHere = false; return true; }, isHere: () => isHere });
    expect(await requestSignature(all)).toEqual({ mustReload: false });
    expect(all.start).not.toHaveBeenCalled();
  });
});
