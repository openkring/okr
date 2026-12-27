// apps/functions/src/contract/generate-contract.ts
//
// Prepares a contract document from a template with form fields (spec 1.246, «Creating the document on the server»).
// The request names the template, the records and the answers; what is printed about a person or an organisation is
// read here. `prepareContractDocument` reads through `GenerateDeps` only, `firestoreGenerateDeps` is the real one.
import { getFirestore } from 'firebase-admin/firestore';
import { HttpsError, type FunctionsErrorCode } from 'firebase-functions/v2/https';

import { invalidPeople, invalidStandardFields, type ContractPeople, type GenerateInput } from '@okr/business-contract-util';
import { checkAnswers, checkTemplateFields, isBlocking, printAnswers, type Answers } from '@okr/content-pdf-template-util';
import { isInputField, isModelSelectField } from '@okr/forms-util';
import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import {
  CategoryCollection, OTHER_OPTION_VALUE, TemplateCollection, TemplateVersionSubcollection,
  type AvatarInfo, type CategoryListModel, type Field, type GeneratedInfo, type TemplateModel, type TemplateVersionModel,
} from '@okr/shared-models';
import {
  convertDateFormatToString, DateFormat, FORM_OTHER_TEXT_MAX, getAvatarName, getCountryName, getItemLabel,
  modelChoiceName, MODEL_SELECT_COLLECTIONS, modelSelectKeyOf, newAvatarInfo, pickCategoryList,
} from '@okr/shared-util-core';

import { createFirestoreDeps, readPostalAddress, translateMessage } from '../workflow/firestore-deps';
import { PARALLEL_PATTERN, type PostalAddress } from './contract-request.util';

type PartyType = 'person' | 'org' | 'resource';
type ReadParty = (modelType: PartyType, key: string) => Promise<AvatarInfo | undefined>;

export interface GenerateDeps {
  readTemplate(key: string): Promise<TemplateModel | undefined>;
  readVersion(key: string, version: number): Promise<TemplateVersionModel | undefined>;
  /** undefined = missing, or not a record of the tenant */
  readParty(modelType: PartyType, key: string, tenantId: string): Promise<AvatarInfo | undefined>;
  /** `parentKey`: 'person.<key>' or 'org.<key>' */
  readPostal(parentKey: string, tenantId: string): Promise<PostalAddress | undefined>;
  /** '' = none */
  readEmail(personKey: string, tenantId: string): Promise<string>;
  readCategory(name: string, tenantId: string): Promise<CategoryListModel | undefined>;
  /** the text of an i18n key; '' = unknown */
  translate(key: string, tenantId: string, language: string): Promise<string>;
}

export interface PreparedDocument {
  /** the data for `renderDocument`, which adds `payee` */
  payload: Record<string, unknown>;
  generated: GeneratedInfo;
  /** the names of the parties without a postal address */
  missingAddress: string[];
  /** the names of the signers without an email; always empty when no patterns are asked for */
  missingEmail: string[];
}

export interface PrepareOptions {
  /** the signature patterns: `available` leaves out who has no email, `required` refuses the document */
  patterns: 'none' | 'available' | 'required';
  documentVersion: string;
  /** StoreDate */
  today: string;
}

/** An address that fits between the marks of a signature pattern. */
const PATTERN_EMAIL = /^[^\s#@<>"]+@[^\s#@<>"]+$/;
const EMAIL_MAX = 254;

/**
 * Checks the request and collects everything the document prints. Refuses with an `HttpsError` whose `details.reason`
 * tells the browser what to correct; no message contains an answer or an address.
 */
export async function prepareContractDocument(
  input: GenerateInput, tenantId: string, opts: PrepareOptions, deps: GenerateDeps,
): Promise<PreparedDocument> {
  const { fields, language } = await loadTemplate(input, tenantId, deps);

  const wrongPeople = invalidPeople(input.people);
  if (wrongPeople.length > 0) throw refusal('invalid-argument', 'invalid-people', { keys: wrongPeople });
  const wrongStandard = invalidStandardFields(input.standard);
  if (wrongStandard.length > 0) throw invalidAnswers(wrongStandard.map((key) => `contract.${key}`));

  const readParty = readOnce((modelType: PartyType, key: string) =>
    isRecordKey(key) ? deps.readParty(modelType, key, tenantId) : Promise.resolve(undefined));
  const people = await loadPeople(input.people, readParty);
  const { answers, printed } = await loadAnswers(fields, input.answers, { tenantId, language, today: opts.today, readParty, deps });

  const readPostal = readOnce((modelType: string, key: string) => deps.readPostal(`${modelType}.${key}`, tenantId));
  const recipientAddress = await readPostal(people.recipient.modelType, people.recipient.key);
  const senderAddress = await readPostal(people.sender.modelType, people.sender.key);
  const missingAddress = [
    ...(recipientAddress ? [] : [getAvatarName(people.recipient)]),
    ...(senderAddress ? [] : [getAvatarName(people.sender)]),
  ];
  const { signatures, missingEmail } = await signaturesOf(people.signers, tenantId, opts.patterns, deps);

  const { name, contractNumber, startDate, endDate } = input.standard;
  const payload = {
    ...printed,
    recipient: { ...printParty(people.recipient, recipientAddress, language), isOrg: people.recipient.modelType === 'org' },
    // left out for a person, so that `{{#if contact}}` is not met
    ...(people.contact && {
      contact: { name: getAvatarName(people.contact), firstName: people.contact.name1, lastName: people.contact.name2 },
    }),
    sender: printParty(people.sender, senderAddress, language),
    contract: { name, number: contractNumber, startDate: printDate(startDate), endDate: printDate(endDate) },
    document: { date: printDate(opts.today), version: opts.documentVersion },
    signatures,
  };
  const generated: GeneratedInfo = { templateKey: input.templateKey, templateVersion: input.templateVersion, answers, ...people };
  return { payload, generated, missingAddress, missingEmail };
}

// ──────────────────────────────────────────
// Refusals
// ──────────────────────────────────────────

type RefusalReason =
  | 'template-not-available' | 'template-mismatch' | 'invalid-answers' | 'invalid-people' | 'foreign-key' | 'missing-email';

function refusal(code: FunctionsErrorCode, reason: RefusalReason, details: { keys?: string[]; names?: string[] } = {}): HttpsError {
  return new HttpsError(code, `contract document refused: ${reason}`, { reason, ...details });
}

function invalidAnswers(keys: string[]): HttpsError {
  return refusal('invalid-argument', 'invalid-answers', { keys });
}

// ──────────────────────────────────────────
// Template
// ──────────────────────────────────────────

/** The fields of the requested version. A newer version may have been published since the wizard was opened. */
async function loadTemplate(input: GenerateInput, tenantId: string, deps: GenerateDeps): Promise<{ fields: Field[]; language: string }> {
  const { templateKey, templateVersion } = input ?? {};
  const isReadable = isRecordKey(templateKey) && Number.isSafeInteger(templateVersion) && templateVersion > 0;
  const template = isReadable ? await deps.readTemplate(templateKey) : undefined;
  if (!template || !isAvailable(template, tenantId)) throw refusal('failed-precondition', 'template-not-available');

  const version = await deps.readVersion(templateKey, templateVersion);
  const fields = version?.fields ?? [];
  if (version?.status !== 'published' || fields.length === 0) throw refusal('failed-precondition', 'template-not-available');

  // imported here, so that the other functions do not load it at cold start
  const { default: Handlebars } = await import('handlebars');
  const findings = checkTemplateFields({ html: version.html, partials: version.partials, fields }, (source) => Handlebars.parse(source));
  if (findings.some(isBlocking)) throw refusal('failed-precondition', 'template-mismatch');
  return { fields, language: template.language ?? 'de' };
}

function isAvailable(template: TemplateModel, tenantId: string): boolean {
  const tenants = template.tenants ?? [];
  return (tenants.includes(tenantId) || tenants.includes('system'))
    && template.isArchived !== true && template.status !== 'archived'
    && (template.kind ?? 'pdf') === 'pdf' && template.category === 'contract';
}

// ──────────────────────────────────────────
// People
// ──────────────────────────────────────────

/** The same people as stored in the database: of the request, only the key and the model type are read. */
async function loadPeople(sent: ContractPeople, readParty: ReadParty): Promise<ContractPeople> {
  const load = async ({ modelType, key }: AvatarInfo): Promise<AvatarInfo> => {
    const party = await readParty(modelType as PartyType, key);
    if (!party) throw refusal('not-found', 'foreign-key');
    return party;
  };
  const recipient = await load(sent.recipient);
  const contact = sent.contact && await load(sent.contact);
  const sender = await load(sent.sender);
  const signers = await Promise.all(sent.signers.map(async ({ side, person }) => ({ side, person: await load(person) })));

  // the pickers do not offer a record without a name
  const isNamed = (party: AvatarInfo) => getAvatarName(party).trim() !== '';
  const areNamed = (side: 'ours' | 'theirs') => signers.every((signer) => signer.side !== side || isNamed(signer.person));
  const hasName = {
    recipient: isNamed(recipient), contact: !contact || isNamed(contact), sender: isNamed(sender),
    signersOurs: areNamed('ours'), signersTheirs: areNamed('theirs'),
  };
  const unnamed = Object.entries(hasName).filter(([, isValid]) => !isValid).map(([place]) => place);
  if (unnamed.length > 0) throw refusal('invalid-argument', 'invalid-people', { keys: unnamed });
  return { recipient, ...(contact && { contact }), sender, signers };
}

function printParty(party: AvatarInfo, address: PostalAddress | undefined, language: string) {
  return {
    name: getAvatarName(party),
    street: address?.street ?? '',
    zipCity: address?.zipCity ?? '',
    country: printCountry(address?.countryCode, language),
  };
}

/** As on an envelope: nothing for Switzerland. */
function printCountry(countryCode: string | undefined, language: string): string {
  const code = (countryCode ?? '').trim().toUpperCase();
  return code === '' || code === 'CH' ? '' : getCountryName(code, language);
}

interface Signature { name: string; side: 'ours' | 'theirs'; pattern: string }

async function signaturesOf(
  signers: GeneratedInfo['signers'], tenantId: string, patterns: PrepareOptions['patterns'], deps: GenerateDeps,
): Promise<{ signatures: Signature[]; missingEmail: string[] }> {
  const readEmail = readOnce((personKey: string) => deps.readEmail(personKey, tenantId));
  const signatures: Signature[] = [];
  const missingEmail = new Set<string>();
  for (const { side, person } of signers) {
    const name = getAvatarName(person);
    const email = patterns === 'none' ? '' : await readEmail(person.key);
    const isUsable = email.length <= EMAIL_MAX && PATTERN_EMAIL.test(email);
    if (patterns !== 'none' && !isUsable) missingEmail.add(name);
    signatures.push({ name, side, pattern: isUsable ? PARALLEL_PATTERN(email) : '' });
  }
  if (patterns === 'required' && missingEmail.size > 0) throw refusal('failed-precondition', 'missing-email', { names: [...missingEmail] });
  return { signatures, missingEmail: [...missingEmail] };
}

// ──────────────────────────────────────────
// Answers
// ──────────────────────────────────────────

interface AnswerContext { tenantId: string; language: string; today: string; readParty: ReadParty; deps: GenerateDeps }

/** The answers to store and the values to print. Adds to `checkAnswers` what only the database knows. */
async function loadAnswers(fields: Field[], sent: unknown, ctx: AnswerContext): Promise<{ answers: Answers; printed: Answers }> {
  const inputs = fields.filter((field) => isInputField(field));
  const source: Answers = typeof sent === 'object' && sent !== null ? { ...sent } : {};

  const tooLong = inputs.filter((field) => isTooLong(field, source[field.key])).map((field) => field.key);
  if (tooLong.length > 0) throw invalidAnswers(tooLong);

  // the names first: a condition of another field can depend on them
  const picked = new Set<string>();
  for (const field of inputs.filter(isModelSelectField)) {
    const party = await readPicked(field.type, source[field.key], source[modelSelectKeyOf(field)], ctx.readParty);
    if (!party) continue;
    source[field.key] = getAvatarName(party);
    picked.add(field.key);
  }

  const { answers, invalidKeys } = checkAnswers(fields, source, ctx.today);
  const invalid = new Set(invalidKeys);
  const readCategory = readOnce((name: string) => name ? ctx.deps.readCategory(name, ctx.tenantId) : Promise.resolve(undefined));
  const labels = new Map<string, string>();
  for (const field of inputs) {
    const answer = answers[field.key];
    if (answer === undefined) continue;
    if (isModelSelectField(field) && !picked.has(field.key)) invalid.add(field.key);
    if (field.type !== 'category') continue;

    const list = await readCategory(field.categoryName);
    const names = (list?.items ?? []).map((item) => item.name).filter((name) => name !== '');
    const values = [answer].flat() as string[];
    // as in `checkAnswers`: no free text when another field has its key
    const takesOther = field.allowOther === true && !inputs.some(({ key }) => key === `${field.key}Other`);
    const isOffered = (value: string) => names.includes(value) || (takesOther && value === OTHER_OPTION_VALUE);
    if (new Set(values).size !== values.length || !values.every(isOffered)) {
      invalid.add(field.key);
      continue;
    }
    for (const value of values.filter((name) => names.includes(name))) {
      labels.set(labelId(field.categoryName, value), await labelOf(list, value, ctx));
    }
  }
  if (invalid.size > 0) throw invalidAnswers([...invalid]);

  const printed = printAnswers(fields, answers, {
    categoryLabel: (categoryName, value) => labels.get(labelId(categoryName, value)) ?? value,
    countryName: (code) => getCountryName(code, ctx.language),
  });
  return { answers, printed };
}

function isTooLong(field: Field, value: unknown): boolean {
  return typeof value === 'string' && value.length > (field.type === 'text' ? DESCRIPTION_LENGTH : FORM_OTHER_TEXT_MAX);
}

/** The record of an answered picker; undefined for an empty one, a typed name or an unknown key. */
async function readPicked(modelType: PartyType, name: unknown, key: unknown, readParty: ReadParty): Promise<AvatarInfo | undefined> {
  if (typeof name !== 'string' || name === '' || !isRecordKey(key)) return undefined;
  const party = await readParty(modelType, key);
  return party && getAvatarName(party) !== '' ? party : undefined;
}

function labelId(categoryName: string, value: string): string {
  return JSON.stringify([categoryName, value]);
}

/** The label of an item as the form shows it; its name when there is no translation. */
async function labelOf(list: CategoryListModel | undefined, value: string, { tenantId, language, deps }: AnswerContext): Promise<string> {
  const label = getItemLabel(list, value);
  return (label.startsWith('@') && await deps.translate(label, tenantId, language)) || value;
}

// ──────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────

/** True for a text that can be the id of a document. */
function isRecordKey(key: unknown): key is string {
  return typeof key === 'string' && key.length <= LONG_NAME_LENGTH && /^[^/]+$/.test(key) && !/^(\.\.?|__.*__)$/.test(key);
}

/** Remembers the answers, so that the same record is read once. */
function readOnce<A extends string[], R>(read: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  const known = new Map<string, Promise<R>>();
  return (...args) => {
    const id = JSON.stringify(args);
    const result = known.get(id) ?? read(...args);
    known.set(id, result);
    return result;
  };
}

function printDate(storeDate: string): string {
  return storeDate === '' ? '' : convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.ViewDate);
}

// ──────────────────────────────────────────
// Firestore
// ──────────────────────────────────────────

export function firestoreGenerateDeps(): GenerateDeps {
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const tenantsOf = (data: Record<string, unknown> | undefined) => (Array.isArray(data?.['tenants']) ? data['tenants'] as string[] : []);

  return {
    async readTemplate(key) {
      const snap = await getFirestore().collection(TemplateCollection).doc(key).get();
      return snap.exists ? { ...snap.data(), okey: snap.id } as TemplateModel : undefined;
    },

    async readVersion(key, version) {
      const snap = await getFirestore().collection(TemplateCollection).doc(key)
        .collection(TemplateVersionSubcollection).doc(String(version)).get();
      return snap.exists ? { ...snap.data(), okey: snap.id } as TemplateVersionModel : undefined;
    },

    async readParty(modelType, key, tenantId) {
      const snap = await getFirestore().collection(MODEL_SELECT_COLLECTIONS[modelType]).doc(key).get();
      const data = snap.data();
      if (!data || !tenantsOf(data).includes(tenantId)) return undefined;
      const label = modelChoiceName(modelType, data);
      return modelType === 'person'
        ? newAvatarInfo(snap.id, text(data['firstName']), text(data['lastName']), 'person', text(data['gender']), '', label)
        : newAvatarInfo(snap.id, '', label, modelType, text(data['type']), text(data['subType']), label);
    },

    readPostal: readPostalAddress,

    readEmail: (personKey, tenantId) => createFirestoreDeps().emailFor(personKey, tenantId),

    async readCategory(name, tenantId) {
      const snap = await getFirestore().collection(CategoryCollection).where('name', '==', name).get();
      const lists = snap.docs.map((doc) => ({ ...doc.data(), okey: doc.id }) as CategoryListModel)
        .filter((list) => list.isArchived !== true && [tenantId, 'system'].some((tenant) => (list.tenants ?? []).includes(tenant)));
      return pickCategoryList(lists, name);
    },

    async translate(key, tenantId, language) {
      for (const candidate of new Set([language, 'de'])) {
        const label = await translateMessage(tenantId, key, {}, candidate);
        if (label !== key) return label;   // an unknown key comes back unchanged
      }
      return '';
    },
  };
}
