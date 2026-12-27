// libs/business/contract/util/src/lib/contract-generated.util.ts
// The input of a generated contract and how it changes the contract (spec 1.246). Shared by the wizard and the
// Cloud Functions, where the input is untrusted: nothing here relies on its declared type.
import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import {
  AvatarInfo, Confidentiality, CONTRACT_TYPES, ContractDocumentRef, ContractModel, ContractParty, ContractType, GeneratedInfo, SigningInfo,
} from '@okr/shared-models';
import { classifyStoreDate, isRenderableStoreDate } from '@okr/shared-util-core';
import { isLoanType } from './contract.util';

export interface ContractStandardFields {
  name: string;
  contractType: ContractType;
  contractNumber: string;
  startDate: string;
  endDate: string;
  confidentiality: Confidentiality;
}

export interface ContractPeople {
  recipient: AvatarInfo;
  contact?: AvatarInfo;
  sender: AvatarInfo;
  signers: GeneratedInfo['signers'];
}

export interface GenerateInput {
  templateKey: string;
  templateVersion: number;
  standard: ContractStandardFields;
  people: ContractPeople;
  answers: Record<string, unknown>;
}

/** What a new version started with, as stored in the contract. It is not saved when somebody changed that meanwhile. */
export interface ContractBase {
  standard: ContractStandardFields;
  /** the parties in the roles of the sender and the recipient */
  parties: { role: 'internal' | 'counterparty'; modelType: string; key: string }[];
}

/**
 * The request of the callable `generateContractDocument`. `baseDocKey` names the file that a new version replaces; to save
 * one, `base` is needed too.
 */
export type GenerateContractRequest = GenerateInput & (
  | { purpose: 'preview'; format: 'pdf' | 'docx'; baseDocKey?: string }
  | { purpose: 'save'; contractKey: string; docKey: string; baseDocKey?: string; base?: ContractBase });

export interface GenerateContractResponse {
  /** preview only: a link that is valid for ten minutes */
  url?: string;
  /** save only */
  contractKey?: string;
  docKey?: string;
  /** the names of the parties without a postal address; empty when the request had already been saved */
  missingAddress: string[];
  /** Word only: the names of the signers without an email */
  missingEmail: string[];
}

/** What the chain of versions needs to know of a document in `contract-documents`. */
export interface ChainDoc {
  okey: string;
  priorVersionKey: string;
  generated?: GeneratedInfo;
  signing?: SigningInfo;
  version: string;
  mimeType: string;
  /** the day it was stored (StoreDate) */
  date?: string;
}

export const MAX_SIGNERS_PER_SIDE = 5;

const CONFIDENTIALITIES: Confidentiality[] = ['internal', 'confidential', 'strictlyConfidential'];

/** The standard fields that are not valid, with the limits of `contractValidations`. */
export function invalidStandardFields(f: ContractStandardFields): (keyof ContractStandardFields)[] {
  const { name, contractType, contractNumber, startDate, endDate, confidentiality } = f ?? {};
  const isEndBeforeStart = isDate(startDate) && isDate(endDate) && startDate !== '' && endDate !== '' && endDate < startDate;
  const isValid: Record<keyof ContractStandardFields, boolean> = {
    name: isTextUpTo(name, LONG_NAME_LENGTH) && name.trim() !== '',
    contractType: CONTRACT_TYPES.includes(contractType),
    contractNumber: isTextUpTo(contractNumber, SHORT_NAME_LENGTH),
    startDate: isDate(startDate),
    endDate: isDate(endDate) && !isEndBeforeStart,
    confidentiality: CONFIDENTIALITIES.includes(confidentiality),
  };
  return (Object.keys(isValid) as (keyof ContractStandardFields)[]).filter((key) => !isValid[key]);
}

/** The places where a person or an organisation is missing or of the wrong kind. */
export function invalidPeople(p: ContractPeople): ('recipient' | 'contact' | 'sender' | 'signersOurs' | 'signersTheirs')[] {
  const { recipient, contact, sender, signers } = p ?? {};
  const isPerson = isAvatarOf(recipient, 'person');
  const isValid = {
    recipient: isPerson || isAvatarOf(recipient, 'org'),
    contact: isPerson ? !contact : isAvatarOf(contact, 'person'),
    sender: isAvatarOf(sender, 'org') || isAvatarOf(sender, 'person'),
    signersOurs: areSigners(signers, 'ours'),
    signersTheirs: areSigners(signers, 'theirs'),
  };
  return (Object.keys(isValid) as (keyof typeof isValid)[]).filter((key) => !isValid[key]);
}

/** The part of a contract that a new version can change. An old contract without a field gets the default of the model. */
export function contractBaseOf(contract: Partial<ContractModel>): ContractBase {
  const defaults = new ContractModel('');
  const { name, contractType, contractNumber, startDate, endDate, confidentiality, parties } = contract;
  return {
    standard: {
      name: name ?? defaults.name, contractType: contractType ?? defaults.contractType, contractNumber: contractNumber ?? defaults.contractNumber,
      startDate: startDate ?? defaults.startDate, endDate: endDate ?? defaults.endDate, confidentiality: confidentiality ?? defaults.confidentiality,
    },
    parties: (parties ?? []).flatMap(({ role, avatar }) =>
      (role === 'internal' || role === 'counterparty' ? [{ role, modelType: avatar?.modelType ?? '', key: avatar?.key ?? '' }] : [])),
  };
}

/**
 * Has the form of a `ContractBase`. Its values are not judged: they are only compared with the contract, and an old
 * contract may hold some that would not be accepted today.
 */
export function isContractBase(value: unknown): value is ContractBase {
  const { standard, parties } = (value ?? {}) as Partial<Record<keyof ContractBase, unknown>>;
  const hasTexts = (record: unknown, keys: string[]) =>
    typeof record === 'object' && record !== null && keys.every((key) => typeof (record as Record<string, unknown>)[key] === 'string');
  return hasTexts(standard, ['name', 'contractType', 'contractNumber', 'startDate', 'endDate', 'confidentiality'])
    && Array.isArray(parties)
    && parties.every((party) => hasTexts(party, ['role', 'modelType', 'key']) && ['internal', 'counterparty'].includes(party.role));
}

/** The contract still holds what `base` says. The order of the parties and their names make no difference. */
export function isSameBase(base: ContractBase, contract: Partial<ContractModel>): boolean {
  const stored = contractBaseOf(contract);
  const partiesOf = ({ parties }: ContractBase) =>
    JSON.stringify([...new Set(parties.map(({ role, modelType, key }) => JSON.stringify([role, modelType, key])))].sort());
  return (Object.keys(stored.standard) as (keyof ContractStandardFields)[]).every((key) => stored.standard[key] === base.standard[key])
    && partiesOf(stored) === partiesOf(base);
}

/**
 * The parties with the new sender and recipient. They take the place of those the previous version had set; all
 * other parties stay, for example a guarantor added by hand. A new party that was already there is kept once.
 */
export function replaceParties(current: ContractParty[], previous: GeneratedInfo | undefined, next: ContractPeople): ContractParty[] {
  let parties = [...(current ?? [])];
  const put = (role: ContractParty['role'], before: AvatarInfo | undefined, avatar: AvatarInfo) => {
    const indexOf = (key: string | undefined) => key ? parties.findIndex((party) => party.role === role && party.avatar?.key === key) : -1;
    const replaced = indexOf(before?.key);
    const index = replaced >= 0 ? replaced : indexOf(avatar.key);
    const party: ContractParty = { role, avatar };
    if (index >= 0) parties[index] = party;
    else parties.push(party);
    parties = parties.filter((other) => other === party || other.role !== role || other.avatar?.key !== avatar.key);
  };
  put('internal', previous?.sender, next.sender);
  put('counterparty', previous?.recipient, next.recipient);
  return parties;
}

const MAX_CHAIN_LENGTH = 50;

/**
 * Reads the files of a contract and everything they replace, for `findGeneratedChain`. `read` answers undefined for a file
 * that does not exist, and rejects when it cannot tell.
 */
export async function collectChainDocs(
  refs: ContractDocumentRef[], read: (docKey: string) => Promise<ChainDoc | undefined>,
): Promise<Map<string, ChainDoc>> {
  const docs = new Map<string, ChainDoc>();
  const asked = new Set<string>();
  let keys = (refs ?? []).map((ref) => ref.docKey);
  for (let level = 0; level < MAX_CHAIN_LENGTH && keys.length > 0; level++) {
    const open = [...new Set(keys)].filter((key) => key && !asked.has(key));
    open.forEach((key) => asked.add(key));
    const found = (await Promise.all(open.map(read))).filter((doc) => doc !== undefined);
    found.forEach((doc) => docs.set(doc.okey, doc));
    keys = found.map((doc) => doc.priorVersionKey);
  }
  return docs;
}

/** The generated file of a contract with its earlier versions, newest first. The newest one can be an upload. */
export function findGeneratedChain(refs: ContractDocumentRef[], docs: ReadonlyMap<string, ChainDoc>): ChainDoc[] {
  for (const ref of refs ?? []) {
    const chain = new Map<string, ChainDoc>();
    let doc = docs.get(ref.docKey);
    while (doc && !chain.has(doc.okey)) {
      chain.set(doc.okey, doc);
      doc = docs.get(doc.priorVersionKey);
    }
    const versions = [...chain.values()];
    if (lastGenerated(versions)) return versions;
  }
  return [];
}

export function lastGenerated(chain: ChainDoc[]): ChainDoc | undefined {
  return chain.find((doc) => doc.generated);
}

/** Why the newest file, listed in the contract as `ref`, takes no new version. */
export function versionBlock(ref: ContractDocumentRef | undefined, head: ChainDoc | undefined): 'signed' | 'signing' | undefined {
  return ref?.docState === 'signed' ? 'signed' : signatureBlock(head?.signing);
}

/** The same for a file with a DeepSign run alone; a file that was signed on paper has none. */
export function signatureBlock(signing: SigningInfo | undefined): 'signed' | 'signing' | undefined {
  if (signing?.state === 'signed' || signing?.state === 'filed') return 'signed';
  return signing?.state === 'running' ? 'signing' : undefined;
}

/** A file that was replaced by a newer version. */
export interface EarlierVersion {
  docKey: string;
  version: string;
  /** StoreDate, '' when unknown */
  date: string;
  state: 'draft' | 'sent' | 'signed' | 'uploaded';
  mimeType: string;
}

/**
 * The chain without its newest file. The state a file had in the contract is gone once it is replaced, so it is derived:
 * a generated file is a draft until it is sent for signature, and of an uploaded one only that is known. The signed file
 * is a file of its own.
 */
export function earlierVersions(chain: ChainDoc[]): EarlierVersion[] {
  const stateOf = (doc: ChainDoc, prior: ChainDoc | undefined): EarlierVersion['state'] => {
    // the signed file carries the run of the file that was sent
    if (doc.signing?.state === 'filed' && prior?.signing?.esignId === doc.signing.esignId) return 'signed';
    if (signatureBlock(doc.signing)) return 'sent';
    return doc.generated ? 'draft' : 'uploaded';
  };
  return chain.map((doc, index): EarlierVersion => ({
    docKey: doc.okey,
    version: doc.version || String(chain.length - index),
    date: doc.date ?? '',
    state: stateOf(doc, chain[index + 1]),
    mimeType: doc.mimeType,
  })).slice(1);
}

export function defaultConfidentiality(type: ContractType): Confidentiality {
  return isLoanType(type) ? 'confidential' : 'internal';
}

function isTextUpTo(value: unknown, maxLength: number): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

/** A complete date, or none. */
function isDate(value: unknown): value is string {
  return value === '' || (typeof value === 'string' && classifyStoreDate(value) === 'full' && isRenderableStoreDate(value));
}

function isAvatarOf(avatar: AvatarInfo | undefined, modelType: AvatarInfo['modelType']): boolean {
  return avatar?.modelType === modelType && typeof avatar.key === 'string' && avatar.key !== '';
}

/** One to `MAX_SIGNERS_PER_SIDE` different persons. An entry of no known side counts against both. */
function areSigners(signers: GeneratedInfo['signers'] | undefined, side: 'ours' | 'theirs'): boolean {
  if (!Array.isArray(signers)) return false;
  const own = signers.filter((signer) => signer?.side === side || !['ours', 'theirs'].includes(signer?.side));
  return own.length > 0 && own.length <= MAX_SIGNERS_PER_SIDE
    && own.every((signer) => signer?.side === side && isAvatarOf(signer.person, 'person'))
    && new Set(own.map((signer) => signer.person.key)).size === own.length;
}
