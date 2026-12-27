import { describe, expect, it } from 'vitest';
import { ContractModel, type SigningInfo } from '@okr/shared-models';
import type { ChainDoc } from './contract-generated.util';
import { openSignature, signatureOffer, signatureProblem } from './contract-signature.util';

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
