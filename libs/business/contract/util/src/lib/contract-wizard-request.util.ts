// libs/business/contract/util/src/lib/contract-wizard-request.util.ts
// How the contract wizard asks `generateContractDocument`, and what it makes of a refusal (spec 1.246).
import type { Field } from '@okr/shared-models';
import { modelSelectKeyOf } from '@okr/shared-util-core';
import type { GenerateInput } from './contract-generated.util';
import type { WizardStep } from './contract-wizard.util';

export const WIZARD_PROBLEMS = [
  'connection', 'busy', 'signIn', 'notAllowed', 'people', 'answers', 'record', 'template', 'mismatch', 'noAccount', 'missingEmail', 'signed',
  'signing', 'alreadySaved', 'changed', 'gone', 'unknown',
] as const;
export type WizardProblemKind = (typeof WIZARD_PROBLEMS)[number];

export interface WizardProblem {
  kind: WizardProblemKind;
  /** the step where the user can solve it */
  step?: WizardStep;
  /** the places and fields concerned, as the server names them */
  keys: string[];
  /** the names of the people concerned */
  names: string[];
}

const BY_REASON: Partial<Record<string, { kind: WizardProblemKind; step?: WizardStep }>> = {
  'template-not-available': { kind: 'template', step: 'template' },
  // withdrawn while the document was made
  'template-archived': { kind: 'template', step: 'template' },
  'template-unpublished': { kind: 'template', step: 'template' },
  // the payment slip of the template needs an account
  'no-payee-iban': { kind: 'noAccount', step: 'template' },
  'qr-iban-needs-reference': { kind: 'noAccount', step: 'template' },
  'template-mismatch': { kind: 'mismatch', step: 'template' },
  'missing-email': { kind: 'missingEmail', step: 'parties' },
  'invalid-people': { kind: 'people', step: 'parties' },
  'invalid-answers': { kind: 'answers', step: 'details' },
  'foreign-key': { kind: 'record', step: 'parties' },
  signed: { kind: 'signed' },
  signing: { kind: 'signing' },
};

const BY_CODE: Partial<Record<string, WizardProblemKind>> = {
  unavailable: 'connection', 'deadline-exceeded': 'connection',
  'resource-exhausted': 'busy',
  'permission-denied': 'notAllowed',
  'not-found': 'gone',
  // no login, or the app itself was not recognised: the role of the user says nothing here
  unauthenticated: 'signIn',
};

/** What went wrong, from the error of the callable. For a new contract, `aborted` means that it is already there. */
export function wizardProblem(error: unknown, isNewContract: boolean): WizardProblem {
  const code = codeOf(error);
  const details = detailsOf(error);
  const reason = typeof details['reason'] === 'string' ? details['reason'] : '';
  // of a new contract, only the template can be gone
  const byReason = BY_REASON[reason] ?? (code === 'not-found' && isNewContract ? BY_REASON['template-not-available'] : undefined);
  const kind = byReason?.kind ?? (code === 'aborted' ? (isNewContract ? 'alreadySaved' : 'changed') : BY_CODE[code] ?? 'unknown');
  // a new version keeps its template: there is no other one to choose
  const step = !isNewContract && byReason?.step === 'template' ? undefined : byReason?.step;
  return { kind, step, keys: textsOf(details['keys']), names: textsOf(details['names']) };
}

/** Saving again would be refused too: the user has to go on from the contract, or from the list when it is gone. */
export function needsContract(kind: WizardProblemKind | undefined, isNewVersion: boolean): boolean {
  if (kind === 'template') return isNewVersion;
  return kind === 'alreadySaved' || kind === 'changed' || kind === 'signed' || kind === 'signing' || kind === 'gone';
}

/** Somebody else changed the contract meanwhile. Also the answer to an upload whose former version is already replaced. */
export function isContractChanged(error: unknown): boolean {
  return codeOf(error) === 'aborted' && detailsOf(error)['reason'] === 'contract-changed';
}

/**
 * The labels of the fields a refusal names, each once. `labels` holds those of the standard fields (`contract.name`) and
 * of the people. The key of a picked record and a free text belong to their field.
 */
export function problemFieldLabels(keys: string[], fields: Field[], labels: Record<string, string>): string[] {
  const found = keys.map((key) => {
    if (labels[key]) return labels[key];
    const field = fields.find((f) => f.key === key) ?? fields.find((f) => modelSelectKeyOf(f) === key || `${f.key}Other` === key);
    return field && (field.label || field.key);
  });
  return [...new Set(found.filter((label): label is string => !!label))];
}

const MAX_ATTEMPTS = 4;
/** the server takes one request in three seconds */
const DEFAULT_WAIT_SECONDS = 3;
const MAX_WAIT_SECONDS = 10;

/**
 * Asks again after a pause while the server still works on the previous request. Undefined when the request is no longer
 * the newest one: its answer and its error do not count any more.
 */
export async function callWithRetry<T>(
  request: () => Promise<T>, isNewest: () => boolean, wait: (ms: number) => Promise<void>,
): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await request();
      return isNewest() ? answer : undefined;
    } catch (error) {
      if (!isNewest()) return undefined;
      if (codeOf(error) !== 'resource-exhausted' || attempt >= MAX_ATTEMPTS) throw error;
      const seconds = detailsOf(error)['retryAfterSeconds'];
      // a little longer than asked, the clocks are not the same
      await wait(Math.min(typeof seconds === 'number' && seconds > 0 ? seconds : DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS) * 1000 + 200);
      if (!isNewest()) return undefined;
    }
  }
}

/**
 * The link to a file to download, '' when there is none. It is asked for every time: a link expires, so the one of the
 * preview may not work any more.
 */
export async function requestDownload(
  preview: (input: GenerateInput, format: 'pdf' | 'docx') => Promise<{ url?: string }>, input: GenerateInput, format: 'pdf' | 'docx',
): Promise<string> {
  return (await preview(input, format)).url ?? '';
}

/** The key of the file to save, with the input it was last sent with. */
export interface SaveAttempt {
  docKey: string;
  sentInput?: string;
}

/** A repeated request keeps its file key, so that the server stores it once. A changed input is another file. */
export function attemptFor(previous: SaveAttempt, input: GenerateInput, newKey: () => string): SaveAttempt {
  const sentInput = JSON.stringify(input);
  const isRepeated = previous.sentInput === undefined || previous.sentInput === sentInput;
  return { docKey: isRepeated ? previous.docKey : newKey(), sentInput };
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code.replace(/^functions\//, '') : '';
}

function detailsOf(error: unknown): Record<string, unknown> {
  const details = (error as { details?: unknown } | undefined)?.details;
  return typeof details === 'object' && details !== null ? details as Record<string, unknown> : {};
}

function textsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}
