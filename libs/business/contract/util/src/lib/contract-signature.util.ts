// libs/business/contract/util/src/lib/contract-signature.util.ts
// Sending a contract for signature (spec 1.246, «Signature»): what the app asks the callable `sendContractForSignature`,
// when it offers to send, and what it makes of a refusal.
import type { ContractModel, SigningInfo } from '@okr/shared-models';
import { codeOf, detailsOf, textsOf } from './callable-error.util';
import { versionBlock, type ChainDoc } from './contract-generated.util';
import { callWithRetry } from './contract-wizard-request.util';

export interface SendForSignatureRequest {
  contractKey: string;
  /** the newest file of the generated chain, as the user saw it */
  baseDocKey: string;
  /** the key of the file that is made for the signature; a repeated request keeps it */
  docKey: string;
  /** `prepare` shows what would be sent and saves nothing */
  step: 'prepare' | 'start';
  /** for `start`: the one that `prepare` returned */
  fingerprint?: string;
}

export interface SendForSignatureResponse {
  /** empty when the run had already been started */
  signers: { name: string; email: string; side: 'ours' | 'theirs' }[];
  /** prepare only: a link to the file, valid for ten minutes */
  url?: string;
  /** prepare only: stands for the file and its signers. Nothing is sent when one of them changed since. */
  fingerprint?: string;
  /** start only */
  esignId?: string;
}

/** Whether the newest file can be sent; undefined when there is none, it is signed, or its run is not over. */
export function signatureOffer(contract: ContractModel, chain: ChainDoc[]): 'send' | 'notPdf' | undefined {
  const head = chain[0];
  if (!head || versionBlock(contract.documents?.find((ref) => ref.docKey === head.okey), head)) return undefined;
  return head.generated || head.mimeType === 'application/pdf' ? 'send' : 'notPdf';
}

/** The run of the newest file while it is open. */
export function openSignature(chain: ChainDoc[]): SigningInfo | undefined {
  const signing = chain[0]?.signing;
  return signing?.state === 'running' ? signing : undefined;
}

export const SIGNATURE_PROBLEMS = [
  'connection', 'busy', 'signIn', 'notAllowed', 'sameEmail', 'missingEmail', 'fieldsMissing', 'notPdf', 'signing', 'signed', 'changed',
  'partiesChanged', 'record', 'template', 'entries', 'sendFailed', 'unclear', 'gone', 'unknown',
] as const;
export type SignatureProblemKind = (typeof SIGNATURE_PROBLEMS)[number];

export interface SignatureProblem {
  kind: SignatureProblemKind;
  /** the names of the people concerned */
  names: string[];
}

const BY_REASON: Partial<Record<string, SignatureProblemKind>> = {
  'same-email': 'sameEmail',
  'missing-email': 'missingEmail',
  'signature-fields-missing': 'fieldsMissing',
  'not-a-pdf': 'notPdf',
  signing: 'signing',
  signed: 'signed',
  'contract-changed': 'changed',
  'parties-changed': 'partiesChanged',
  'foreign-key': 'record',
  'template-not-available': 'template',
  'template-archived': 'template',
  'template-unpublished': 'template',
  'template-mismatch': 'template',
  'no-payee-iban': 'template',
  'qr-iban-needs-reference': 'template',
  'invalid-answers': 'entries',
  'invalid-people': 'entries',
  'send-failed': 'sendFailed',
  'send-unclear': 'unclear',
};

const BY_CODE: Partial<Record<string, SignatureProblemKind>> = {
  unavailable: 'connection', 'deadline-exceeded': 'connection',
  'resource-exhausted': 'busy',
  unauthenticated: 'signIn',
  'permission-denied': 'notAllowed',
  'not-found': 'gone',
};

/** What went wrong, from the error of the callable. */
export function signatureProblem(error: unknown): SignatureProblem {
  const details = detailsOf(error);
  const reason = typeof details['reason'] === 'string' ? details['reason'] : '';
  return { kind: BY_REASON[reason] ?? BY_CODE[codeOf(error)] ?? 'unknown', names: textsOf(details['names']) };
}

/**
 * Whether the file that the wizard saved can be sent now. `waiting`: the contract page still shows the state before it was
 * saved. `replaced`: somebody has made a newer file since.
 */
export function sendRequestState(docKey: string, chain: ChainDoc[]): 'start' | 'replaced' | 'waiting' {
  const position = chain.findIndex((doc) => doc.okey === docKey);
  if (position < 0) return 'waiting';
  return position === 0 ? 'start' : 'replaced';
}

export type SignatureStep = 'preparing' | 'confirming' | 'starting';

/** What sending needs from the page. */
export interface SignatureSteps {
  prepare: () => Promise<SendForSignatureResponse>;
  /** asks the user; false = not sent */
  confirm: (prepared: SendForSignatureResponse) => Promise<boolean>;
  start: (fingerprint: string | undefined) => Promise<SendForSignatureResponse>;
  onStep: (step: SignatureStep) => void;
  /** false once the user has left the contract: what comes after does not count any more */
  isHere: () => boolean;
  wait: (ms: number) => Promise<void>;
}

/** Another state than the page shows was the reason of the refusal. */
const OUTDATED: readonly SignatureProblemKind[] = ['signing', 'signed', 'changed'];

/**
 * Prepares, asks the user and sends. Never throws.
 * `mustReload`: the contract was sent, or may have been (the answer can get lost), or the page shows an older state.
 */
export async function requestSignature(
  { prepare, confirm, start, onStep, isHere, wait }: SignatureSteps,
): Promise<{ problem?: SignatureProblem; mustReload: boolean }> {
  let isStartAsked = false;
  try {
    onStep('preparing');
    const prepared = await callWithRetry(prepare, isHere, wait);
    if (!prepared) return { mustReload: false };
    onStep('confirming');
    if (!await confirm(prepared) || !isHere()) return { mustReload: false };
    onStep('starting');
    isStartAsked = true;
    await callWithRetry(() => start(prepared.fingerprint), isHere, wait);
    return { mustReload: isHere() };
  } catch (error) {
    if (!isHere()) return { mustReload: false };
    const problem = signatureProblem(error);
    return { problem, mustReload: isStartAsked || OUTDATED.includes(problem.kind) };
  }
}
