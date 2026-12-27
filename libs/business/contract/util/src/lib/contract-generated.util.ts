// libs/business/contract/util/src/lib/contract-generated.util.ts
// The input of a generated contract and how it changes the contract (spec 1.246). Shared by the wizard and the
// Cloud Functions, where the input is untrusted: nothing here relies on its declared type.
import { LONG_NAME_LENGTH, SHORT_NAME_LENGTH } from '@okr/shared-constants';
import { AvatarInfo, Confidentiality, CONTRACT_TYPES, ContractParty, ContractType, GeneratedInfo } from '@okr/shared-models';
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
    sender: isAvatarOf(sender, 'org'),
    signersOurs: areSigners(signers, 'ours'),
    signersTheirs: areSigners(signers, 'theirs'),
  };
  return (Object.keys(isValid) as (keyof typeof isValid)[]).filter((key) => !isValid[key]);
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
