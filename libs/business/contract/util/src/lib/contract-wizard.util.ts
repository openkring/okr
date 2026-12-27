// libs/business/contract/util/src/lib/contract-wizard.util.ts
// The steps, presets and request of the contract wizard (spec 1.246). Pure: the store holds what the user chose, and
// everything preset is computed from it, so that a preset never overwrites an entry.
import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import {
  type AvatarInfo, type ContractModel, type ContractParty, type Field, type GeneratedInfo, OTHER_OPTION_VALUE, type TemplateModel, type TemplateVersionModel,
} from '@okr/shared-models';
import { FORM_OTHER_TEXT_MAX, getAvatarName, modelSelectKeyOf } from '@okr/shared-util-core';
import {
  type ChainDoc, type ContractBase, contractBaseOf, type ContractPeople, type ContractStandardFields, defaultConfidentiality, type GenerateInput, invalidPeople, invalidStandardFields,
  lastGenerated,
} from './contract-generated.util';

export type WizardStep = 'template' | 'parties' | 'details' | 'preview';
export const WIZARD_STEPS: readonly WizardStep[] = ['template', 'parties', 'details', 'preview'];

/** The answers of the template's form, by field key (with `<key>Key` and `<key>Other`). */
type Answers = GenerateInput['answers'];
export type ContractPeopleDraft = Partial<ContractPeople>;

export interface WizardData {
  template?: TemplateModel;
  version?: TemplateVersionModel;
  people: ContractPeopleDraft;
  standard: ContractStandardFields;
  answers: Answers;
  /** the file that a new version replaces */
  baseDocKey?: string;
  /** the contract as the new version found it */
  base?: ContractBase;
}

/** Who the user chose. A list that is there replaces the preset signers of its side, also an empty one. */
export interface PeopleChoices {
  recipient?: AvatarInfo;
  contact?: AvatarInfo;
  sender?: AvatarInfo;
  ours?: AvatarInfo[];
  theirs?: AvatarInfo[];
}

/** The standard fields the user edited; a field that is there is never preset again. */
export type StandardChoices = Partial<ContractStandardFields>;

export interface WizardAnswers {
  answers: Answers;
  /** false until the form has reported that it is valid */
  isValid: boolean;
  /** the user entered something here; false for answers that were only carried over */
  isEdited: boolean;
}

/** The answers the user gave for a template, with the fields they were given for. */
export interface TemplateAnswers {
  templateKey: string;
  fields: Field[];
  answers: Answers;
}

/** A template that can be chosen, with its published version. */
export interface TemplateEntry {
  template: TemplateModel;
  version: TemplateVersionModel;
}

/** What was read of the templates. */
export interface TemplateRead {
  /** the published templates; without a version, it could not be read */
  loaded: { template: TemplateModel; version: TemplateVersionModel | undefined; hasFailed: boolean }[];
  fromCache: boolean;
  failed: boolean;
}

export interface TemplateList {
  state: 'loading' | 'failed' | 'none' | 'list';
  entries: TemplateEntry[];
  /** something could not be read: there may be more templates than these */
  hasFailed: boolean;
  /** the list is complete, as the server knows it */
  isConfirmed: boolean;
}

// ──────────────────────────────────────────
// Steps
// ──────────────────────────────────────────

/** A new version starts at the details, unless a party was replaced in the contract: then somebody has to be chosen. */
export function firstStep(templateCount: number, isNewVersion: boolean, haveChangedParties = false): WizardStep {
  if (isNewVersion) return haveChangedParties ? 'parties' : 'details';
  return templateCount === 1 ? 'parties' : 'template';
}

export function stepAfter(step: WizardStep): WizardStep {
  return WIZARD_STEPS[Math.min(WIZARD_STEPS.indexOf(step) + 1, WIZARD_STEPS.length - 1)];
}

export function stepBefore(step: WizardStep): WizardStep {
  return WIZARD_STEPS[Math.max(WIZARD_STEPS.indexOf(step) - 1, 0)];
}

export function canLeaveStep(step: WizardStep, data: WizardData, answersValid: boolean): boolean {
  switch (step) {
    case 'template': return !!data.template && !!data.version?.fields?.length;
    case 'parties': return invalidPeople(data.people as ContractPeople).length === 0;
    case 'details': return answersValid && invalidStandardFields(data.standard).length === 0
      && overlongAnswers(data.version?.fields ?? [], data.answers).length === 0;
    case 'preview': return true;
  }
}

/** A published contract template with a form. */
export function isOffered(template: TemplateModel, version: TemplateVersionModel | undefined): boolean {
  return template.category === 'contract' && !template.isArchived && template.currentVersion > 0
    && version?.status === 'published' && (version.fields ?? []).length > 0;
}

/**
 * What step 1 shows. `read` is undefined before the first answer; `isWaiting` is false when the device is offline or the
 * server took too long, so that loading always ends. `isReadAgain`: the user asked for the templates again, and `read` is
 * still the former answer.
 */
export function offeredTemplates(read: TemplateRead | undefined, isWaiting: boolean, isReadAgain = false): TemplateList {
  const loaded = read?.loaded ?? [];
  const entries = loaded.flatMap(({ template, version }) => (version && isOffered(template, version) ? [{ template, version }] : []));
  if (isReadAgain && isWaiting) return { state: entries.length > 0 ? 'list' : 'loading', entries, hasFailed: false, isConfirmed: false };
  // the current version of a template exists: if there is none, it is not in the cache of an offline device
  const isUnread = !!read?.failed || loaded.some(({ version, hasFailed }) => hasFailed || !version);
  const isFromServer = !!read && !read.fromCache && !isUnread;
  // the current version is published; anything else is an older state of the cache
  const isConfirmed = isFromServer && loaded.every(({ version }) => version?.status === 'published');
  const state = entries.length > 0 ? 'list'
    : isUnread ? 'failed'
    : isWaiting && !isConfirmed ? 'loading'
    : isFromServer ? 'none' : 'failed';
  return { state, entries, hasFailed: isUnread || state === 'failed', isConfirmed };
}

// ──────────────────────────────────────────
// People
// ──────────────────────────────────────────

/** Adds the signers of a side that has none: the recipient or its contact person, and the sender or, for an organisation, the current user. */
export function presetPeople(p: ContractPeopleDraft, currentUser: AvatarInfo | undefined): ContractPeopleDraft {
  const contact = p.recipient?.modelType === 'org' ? p.contact : undefined;
  const signerOf = { theirs: p.recipient?.modelType === 'person' ? p.recipient : contact, ours: p.sender?.modelType === 'person' ? p.sender : currentUser };
  const signers = (['theirs', 'ours'] as const).flatMap((side) => {
    const own = (p.signers ?? []).filter((signer) => signer.side === side);
    return own.length > 0 ? own : toSigners(side, signerOf[side] ? [signerOf[side]] : []);
  });
  return { ...p, contact, signers };
}

/** The people who can read the contract in the app because they are a party to it, for the notice before saving. */
export function peopleWithAccess({ recipient, sender }: ContractPeopleDraft): AvatarInfo[] {
  const people = [recipient, sender].filter((party): party is AvatarInfo => party?.modelType === 'person' && !!party.key);
  return people.filter((person, i) => people.findIndex(({ key }) => key === person.key) === i);
}

/**
 * Who is proposed as sender: the organisation of the tenant. A tenant without one belongs to a person, who is proposed
 * to themself only: anybody else must choose.
 */
export function presetSender(ownOrg: AvatarInfo | undefined, currentUser: AvatarInfo | undefined, isOwner: boolean): AvatarInfo | undefined {
  return ownOrg ?? (isOwner ? currentUser : undefined);
}

/** The people of the contract: what the user chose, and the presets for the rest. */
export function peopleFrom(choices: PeopleChoices, currentUser: AvatarInfo | undefined, ownSender: AvatarInfo | undefined): ContractPeopleDraft {
  const { recipient, contact, sender, ours, theirs } = choices;
  const preset = presetPeople({ recipient, contact, sender: sender ?? ownSender }, currentUser);
  const signersOf = (side: 'ours' | 'theirs', chosen: AvatarInfo[] | undefined) =>
    chosen ? toSigners(side, chosen) : (preset.signers ?? []).filter((signer) => signer.side === side);
  return { ...preset, signers: [...signersOf('theirs', theirs), ...signersOf('ours', ours)] };
}

/** The people of an earlier version, as if the user had chosen them: nothing is preset for them. */
export function peopleChoicesOf({ recipient, contact, sender, signers }: ContractPeopleDraft): PeopleChoices {
  const signersOf = (side: 'ours' | 'theirs') => (signers ?? []).filter((signer) => signer.side === side).map((signer) => signer.person);
  return { recipient, contact, sender, ours: signersOf('ours'), theirs: signersOf('theirs') };
}

/** The contact person and the signers of the other side belong to the recipient, and go with it. */
export function changeRecipient(choices: PeopleChoices, recipient: AvatarInfo): PeopleChoices {
  const isSame = choices.recipient?.key === recipient.key && choices.recipient.modelType === recipient.modelType;
  return isSame ? { ...choices, recipient } : { ...choices, contact: undefined, theirs: undefined, recipient };
}

/** Adds or removes a person of a list that holds each one once. */
export function togglePerson(people: AvatarInfo[], person: AvatarInfo, isIncluded: boolean): AvatarInfo[] {
  const isThere = people.some((other) => other.key === person.key);
  if (isIncluded) return isThere ? people : [...people, person];
  return people.filter((other) => other.key !== person.key);
}

function toSigners(side: 'ours' | 'theirs', people: AvatarInfo[]): GeneratedInfo['signers'] {
  return people.map((person) => ({ side, person }));
}

// ──────────────────────────────────────────
// Standard fields
// ──────────────────────────────────────────

/** «Beratungsvertrag – Muster AG», cut to the length of a contract name. */
export function presetName(templateName: string, recipient: AvatarInfo): string {
  const name = `${templateName.trim()} – ${getAvatarName(recipient)}`;
  if (name.length <= LONG_NAME_LENGTH) return withoutLooseEnd(name);
  const cut = name.slice(0, LONG_NAME_LENGTH);
  const isBetweenWords = /\s/.test(name.charAt(LONG_NAME_LENGTH));
  const lastSpace = cut.lastIndexOf(' ');
  // a very long word is cut, so that the name keeps more than its first words
  const isNearEnd = lastSpace > LONG_NAME_LENGTH - 30;
  return withoutLooseEnd(!isBetweenWords && isNearEnd ? cut.slice(0, lastSpace) : cut);
}

/** The standard fields of the contract: what the user edited, and the presets for the rest. */
export function standardFrom(choices: StandardChoices, template: TemplateModel | undefined, recipient: AvatarInfo | undefined): ContractStandardFields {
  const contractType = choices.contractType ?? template?.contractType ?? 'other';
  return {
    name: template && recipient ? presetName(template.name, recipient) : '',
    contractNumber: '',
    startDate: '',
    endDate: '',
    confidentiality: defaultConfidentiality(contractType),
    ...choices,
    contractType,
  };
}

/** The choices with the fields that differ between what the form showed and what it reports. */
export function changeStandard(choices: StandardChoices, shown: ContractStandardFields, reported: ContractStandardFields): StandardChoices {
  const changed = (Object.keys(shown) as (keyof ContractStandardFields)[]).filter((key) => reported[key] !== shown[key]);
  return changed.length === 0 ? choices : { ...choices, ...Object.fromEntries(changed.map((key) => [key, reported[key]])) };
}

/** Without a space, a dash or half a character at the end. */
function withoutLooseEnd(name: string): string {
  return name.replace(/[\uD800-\uDBFF]$/, '').replace(/[\s–-]+$/, '');
}

// ──────────────────────────────────────────
// Answers
// ──────────────────────────────────────────

/** The answers a form starts with. It has not checked them yet, also not those carried over from another version. */
export function startAnswers(carriedOver: Answers = {}): WizardAnswers {
  return { answers: carriedOver, isValid: false, isEdited: false };
}

/** The answers the form reports, without its own helper values. */
export function changeAnswers(fields: Field[], state: WizardAnswers, reported: Answers): WizardAnswers {
  const answers = fieldAnswers(fields, reported);
  return { ...state, answers, isEdited: state.isEdited || !areSameAnswers(state.answers, answers) };
}

/** The same is answered. A form reports its empty fields too; they make no difference. */
export function areSameAnswers(a: Answers, b: Answers): boolean {
  const text = (value: unknown) => (isAnswered(value) ? JSON.stringify(value) : '');
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => text(a[key]) === text(b[key]));
}

/** Puts the answers of a template aside, the last edited one at the end. Answers that were only carried over are no own ones. */
export function keepAnswers(kept: TemplateAnswers[], templateKey: string, fields: Field[], current: WizardAnswers): TemplateAnswers[] {
  if (!current.isEdited) return kept;
  return [...kept.filter((other) => other.templateKey !== templateKey), { templateKey, fields, answers: current.answers }];
}

/**
 * The answers a chosen template starts with: its own ones, also when they are half filled, otherwise what fits of the
 * template that was edited last.
 */
export function answersFor(
  kept: TemplateAnswers[], templateKey: string, fields: Field[], carryOver: (fields: Field[], previous: Answers) => Answers,
): WizardAnswers {
  const own = kept.find((other) => other.templateKey === templateKey);
  if (own) return { ...startAnswers(answersOfSameFields(own, fields)), isEdited: true };
  const last = kept.at(-1);
  return startAnswers(last ? carryOver(fields, last.answers) : {});
}

/** The answers whose field is still there with the same type, right or wrong: the form says what to correct. */
function answersOfSameFields(own: TemplateAnswers, fields: Field[]): Answers {
  const keys = fields.filter((field) => own.fields.some((other) => other.key === field.key && takesSameAnswer(other, field)))
    // a free text needs a field that still takes one
    .filter((field) => field.type !== 'category' || field.allowOther === true || !isOtherChosen(own.answers[field.key]))
    .flatMap((field) => [field.key, ...[modelSelectKeyOf(field), otherKeyOf(field)].filter((key) => !isFieldKey(fields, key))]);
  return Object.fromEntries(Object.entries(own.answers).filter(([key]) => keys.includes(key)));
}

/** Same type, and for a choice also the same list with one or with several answers. */
function takesSameAnswer(before: Field, after: Field): boolean {
  if (before.type !== after.type) return false;
  if (before.type !== 'category' || after.type !== 'category') return true;
  return before.categoryName === after.categoryName && (before.display === 'checkboxes') === (after.display === 'checkboxes');
}

function isOtherChosen(value: unknown): boolean {
  return [value].flat().includes(OTHER_OPTION_VALUE);
}

/** The fields with an answer that is longer than the server takes, in the order of the fields. */
export function overlongAnswers(fields: Field[], answers: Answers): { key: string; max: number }[] {
  return fields.flatMap((field) => {
    const max = field.type === 'text' ? DESCRIPTION_LENGTH : FORM_OTHER_TEXT_MAX;
    if (isLongerThan(answers[field.key], max)) return [{ key: field.key, max }];
    const isOtherTooLong = field.type === 'category' && !isFieldKey(fields, otherKeyOf(field)) && isLongerThan(answers[otherKeyOf(field)], FORM_OTHER_TEXT_MAX);
    return isOtherTooLong ? [{ key: field.key, max: FORM_OTHER_TEXT_MAX }] : [];
  });
}

/** Only the answers of the fields, with the key of a picked record and a free text. */
function fieldAnswers(fields: Field[], answers: Answers): Answers {
  const keys = new Set(fields.flatMap((field) => [field.key, modelSelectKeyOf(field), otherKeyOf(field)]));
  return Object.fromEntries(Object.entries(answers).filter(([key]) => keys.has(key)));
}

function otherKeyOf(field: Field): string {
  return `${field.key}Other`;
}

function isFieldKey(fields: Field[], key: string): boolean {
  return fields.some((field) => field.key === key);
}

function isLongerThan(value: unknown, max: number): boolean {
  return typeof value === 'string' && value.length > max;
}

/**
 * Why step 3 cannot be left: what is still empty and what is wrong, a standard field as `contract.<field>`.
 * `invalidAnswers` are the keys the check of the answers refuses; `pickerKeys` are the fields that take only a record
 * of their list, which that check does not know.
 */
export function openDetails(data: WizardData, answersValid: boolean, invalidAnswers: string[], pickerKeys: string[]): { missing: string[]; toCheck: string[] } {
  const isBlank = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);
  const standard = invalidStandardFields(data.standard).map((key) => ({ key: `contract.${key}`, value: data.standard[key] as unknown }));
  const unpicked = pickerKeys.filter((key) => !isBlank(data.answers[key]) && isBlank(data.answers[`${key}Key`]));
  const answers = answersValid ? [] : [...new Set([...invalidAnswers, ...unpicked])].map((key) => ({ key, value: data.answers[key] }));
  const open = [...standard, ...answers];
  return {
    missing: open.filter(({ value }) => isBlank(value)).map(({ key }) => key),
    toCheck: open.filter(({ value }) => !isBlank(value)).map(({ key }) => key),
  };
}

// ──────────────────────────────────────────
// New version
// ──────────────────────────────────────────

/**
 * What a new version starts with: the standard fields of the contract as it is now, and the people and the answers of its
 * newest generated file. An answer is dropped when `version` has no field for it any more, and so are a recipient and a
 * sender who are no longer a party in that role.
 */
export function newVersionData(
  contract: ContractModel, chain: ChainDoc[], template: TemplateModel, version: TemplateVersionModel,
  carryOver: (fields: Field[], previous: Answers) => Answers,
): WizardData {
  const generated = lastGenerated(chain)?.generated;
  const { name, contractType, contractNumber, startDate, endDate, confidentiality } = contract;
  return {
    template,
    version,
    people: generated ? remainingPeople(contract, generated) : {},
    standard: {
      name: name ?? '', contractType, contractNumber: contractNumber ?? '', startDate: startDate ?? '', endDate: endDate ?? '',
      confidentiality: confidentiality ?? defaultConfidentiality(contractType),
    },
    answers: carryOver(version.fields ?? [], generated?.answers ?? {}),
    baseDocKey: chain[0]?.okey,
    base: contractBaseOf(contract),
  };
}

/** A party that was replaced by hand must not come back with the next version: it could open the contract again. */
function remainingPeople(contract: ContractModel, { recipient, contact, sender, signers }: GeneratedInfo): ContractPeopleDraft {
  const isParty = arePartiesStill(contract, { recipient, sender });
  return {
    ...(isParty.recipient ? { recipient, ...(contact ? { contact } : {}) } : {}),
    ...(isParty.sender ? { sender } : {}),
    signers: signers.filter(({ side }) => (side === 'theirs' ? isParty.recipient : isParty.sender)),
  };
}

/** Whether the recipient and the sender of a generated file are still parties of the contract in their roles. */
export function arePartiesStill(contract: Partial<ContractModel>, { recipient, sender }: Pick<GeneratedInfo, 'recipient' | 'sender'>) {
  const isParty = (role: ContractParty['role'], avatar: AvatarInfo) => (contract.parties ?? []).some((party) =>
    party.role === role && party.avatar?.key === avatar.key && party.avatar.modelType === avatar.modelType);
  return { recipient: isParty('counterparty', recipient), sender: isParty('internal', sender) };
}

/** What the user should know before a new version is made with version `version` of the template. */
export function newVersionHints(contract: ContractModel, chain: ChainDoc[], version: number): ('uploadedNewer' | 'partiesChanged' | 'templateChanged')[] {
  const last = lastGenerated(chain);
  if (!last?.generated) return [];
  const isParty = arePartiesStill(contract, last.generated);
  return [
    ...(last === chain[0] ? [] : ['uploadedNewer' as const]),
    ...(isParty.recipient && isParty.sender ? [] : ['partiesChanged' as const]),
    ...(last.generated.templateVersion === version ? [] : ['templateChanged' as const]),
  ];
}

/** The user changed something of what a new version started with. The empty fields that the form reports do not count. */
export function hasChanged(loaded: WizardData, current: WizardData): boolean {
  const peopleKeys = (people: ContractPeopleDraft) => {
    const { recipient, contact, sender, ours, theirs } = peopleChoicesOf(people);
    return JSON.stringify([recipient?.modelType, sender?.modelType, ...[recipient, contact, sender].map((avatar) => avatar?.key), ours?.map(({ key }) => key), theirs?.map(({ key }) => key)]);
  };
  return (Object.keys(loaded.standard) as (keyof ContractStandardFields)[]).some((key) => loaded.standard[key] !== current.standard[key])
    || peopleKeys(loaded.people) !== peopleKeys(current.people)
    || !areSameAnswers(loaded.answers, current.answers);
}

// ──────────────────────────────────────────
// Leaving and saving
// ──────────────────────────────────────────

/** What the user entered, without the presets. */
export interface WizardEntries {
  template?: TemplateModel;
  people: PeopleChoices;
  standard: StandardChoices;
  /** for the chosen template, and for those chosen before */
  answers: Answers[];
}

/** Something the user entered would be lost. The choice of the template and the presets do not count. */
export function hasUnsaved(entries: WizardEntries, saved: boolean): boolean {
  if (saved) return false;
  const { template, people, standard, answers } = entries;
  const preset = standardFrom({}, template, people.recipient);
  const hasStandard = (Object.keys(standard) as (keyof ContractStandardFields)[]).some((key) => standard[key] !== preset[key]);
  return Object.values(people).some((choice) => choice !== undefined) || hasStandard
    || answers.some((given) => Object.values(given).some(isAnswered));
}

/** The request, without what differs between a preview and saving; undefined while something is missing. */
export function generateInput(data: WizardData): GenerateInput | undefined {
  const { template, version, standard, answers } = data;
  const people = data.people as ContractPeople;
  if (!template || !version?.fields || invalidPeople(people).length > 0) return undefined;
  const { recipient, contact, sender, signers } = people;
  return {
    templateKey: template.okey,
    templateVersion: version.version,
    standard,
    people: { recipient, ...(contact ? { contact } : {}), sender, signers },
    answers: fieldAnswers(version.fields, answers),
  };
}

/** The pages to go back to from the saved contract: the wizard is not one of them. */
export function historyAfterSave(history: readonly string[], contractUrl: string): string[] {
  const before = history.filter((url) => !/^\/contract\/new(-version)?(\/|\?|$)/.test(url));
  return before.at(-1) === contractUrl ? before : [...before, contractUrl];
}

function isAnswered(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== false;
}
