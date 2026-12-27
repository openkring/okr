// apps/functions/src/contract/generate-contract.ts
//
// Prepares a contract document from a template with form fields (spec 1.246, «Creating the document on the server»).
// The request names the template, the records and the answers; what is printed about a person or an organisation is
// read here. `prepareContractDocument` reads through `GenerateDeps` only, `firestoreGenerateDeps` is the real one.
// The callable `generateContractDocument` renders what was prepared, for a preview or to save it in a contract.
import { createHash, randomUUID } from 'crypto';
import { FieldValue, getFirestore, type DocumentReference, type DocumentSnapshot, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/v2';
import { HttpsError, type FunctionsErrorCode } from 'firebase-functions/v2/https';

import {
  applyDerivedFields, findGeneratedChain, invalidPeople, invalidStandardFields, isContractBase, isSameBase, lastGenerated, replaceParties,
  versionBlock, withoutForeignTerms, type ChainDoc, type ContractBase, type ContractPeople, type ContractStandardFields,
  type GenerateContractRequest, type GenerateContractResponse, type GenerateInput, type SendForSignatureResponse,
} from '@okr/business-contract-util';
import { checkAnswers, checkTemplateFields, isBlocking, printAnswers, type Answers } from '@okr/content-pdf-template-util';
import { isInputField, isModelSelectField } from '@okr/forms-util';
import { DESCRIPTION_LENGTH, LONG_NAME_LENGTH } from '@okr/shared-constants';
import {
  CategoryCollection, ContractCollection, ContractDocumentCollection, ContractModel, OTHER_OPTION_VALUE, TemplateCollection, TemplateVersionSubcollection,
  type AvatarInfo, type CategoryListModel, type ContractDocumentRef, type Field, type GeneratedInfo, type SigningInfo, type TemplateModel,
  type TemplateVersionModel,
} from '@okr/shared-models';
import {
  convertDateFormatToString, DateFormat, FORM_OTHER_TEXT_MAX, getAvatarName, getCountryName, getItemLabel, getTodayStr,
  modelChoiceName, MODEL_SELECT_COLLECTIONS, modelSelectKeyOf, newAvatarInfo, pickCategoryList,
} from '@okr/shared-util-core';

import { onSecureCall } from '../_shared/secure-call';
import { privateBucket } from '../_storage/private-bucket';
import { checkRateLimit } from '../pdf/rate-limiter';
import { renderDocument, type RenderOverrides } from '../pdf/render-document';
import { createFirestoreDeps, readPostalAddress, translateMessage } from '../workflow/firestore-deps';
import { loadViewer, loadWritableContract, type ContractCaller } from './caller';
import {
  buildContractDocument, canWriteContracts, contractDocumentPath, nextVersionOf, upsertDocumentRef, type ContractFile, type DocData,
} from './contract-document.util';
import { PARALLEL_PATTERN, type PostalAddress } from './contract-request.util';

const CF = 'generateContractDocument';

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
  /** who signs; without an email unless patterns are asked for */
  signers: Signer[];
}

export type Signer = SendForSignatureResponse['signers'][number];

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
  const { signatures, missingEmail, signers } = await signaturesOf(people.signers, tenantId, opts.patterns, deps);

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
  return { payload, generated, missingAddress, missingEmail, signers };
}

// ──────────────────────────────────────────
// Refusals
// ──────────────────────────────────────────

type RefusalReason =
  | 'template-not-available' | 'template-mismatch' | 'invalid-answers' | 'invalid-people' | 'foreign-key' | 'missing-email'
  | 'contract-changed' | 'signed' | 'signing' | 'same-email' | 'not-a-pdf' | 'parties-changed' | 'signature-fields-missing' | 'send-failed'
  | 'send-unclear' | 'no-answer' | 'not-withdrawn';

export function refusal(code: FunctionsErrorCode, reason: RefusalReason, details: { keys?: string[]; names?: string[] } = {}): HttpsError {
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
  signers: GeneratedInfo['signers'], tenantId: string, patterns: PrepareOptions['patterns'], deps: Pick<GenerateDeps, 'readEmail'>,
): Promise<{ signatures: Signature[]; missingEmail: string[]; signers: Signer[] }> {
  const readEmail = readOnce((personKey: string) => deps.readEmail(personKey, tenantId));
  const signatures: Signature[] = [];
  const found: Signer[] = [];
  const missingEmail = new Set<string>();
  for (const { side, person } of signers) {
    const name = getAvatarName(person);
    const stored = patterns === 'none' ? '' : await readEmail(person.key);
    const email = stored.length <= EMAIL_MAX && PATTERN_EMAIL.test(stored) ? stored : '';
    if (patterns !== 'none' && !email) missingEmail.add(name);
    signatures.push({ name, side, pattern: email && PARALLEL_PATTERN(email) });
    found.push({ name, email, side });
  }
  if (patterns === 'required') {
    if (missingEmail.size > 0) throw refusal('failed-precondition', 'missing-email', { names: [...missingEmail] });
    refuseSameEmail(found);
  }
  return { signatures, missingEmail: [...missingEmail], signers: found };
}

/** DeepSign asks an address once, so two signers cannot share one. */
function refuseSameEmail(signers: Signer[]): void {
  const idOf = ({ email }: Signer) => email.trim().toLowerCase();
  const shared = signers.filter((signer) => signers.some((other) => other !== signer && idOf(other) === idOf(signer)));
  if (shared.length > 0) throw refusal('failed-precondition', 'same-email', { names: shared.map(({ name }) => name) });
}

/** The signers of a generated file as they are stored now, each with an address of their own. */
export async function loadSigners(signers: GeneratedInfo['signers'], tenantId: string, deps: GenerateDeps): Promise<Signer[]> {
  const current = await Promise.all(signers.map(async ({ side, person }) => {
    const stored = await deps.readParty('person', person.key, tenantId);
    if (!stored) throw refusal('not-found', 'foreign-key');
    return { side, person: stored };
  }));
  return (await signaturesOf(current, tenantId, 'required', deps)).signers;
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
export function isRecordKey(key: unknown): key is string {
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

// ──────────────────────────────────────────
// Saving
// ──────────────────────────────────────────

const MAX_CHAIN_STEPS = 50;

export type ReadDocuments = (...refs: DocumentReference[]) => Promise<DocumentSnapshot[]>;

/** What decides whether a document can be saved. */
export interface SavedState {
  contract: DocData | undefined;
  /** the document with the key of the request */
  document: DocData | undefined;
  chain: ChainDoc[];
}

export interface SaveTarget {
  tenantId: string;
  contractKey: string;
  docKey: string;
  /** the file that the new version replaces; '' = a new contract */
  baseDocKey: string;
  /** for a new version: what it started with */
  base?: ContractBase;
}

export interface SaveArgs extends SaveTarget {
  /** as read in the same transaction */
  saved: SavedState;
  standard: ContractStandardFields;
  generated: GeneratedInfo;
  file: Pick<ContractFile, 'path' | 'mimeType' | 'size' | 'hash' | 'authorKey'>;
  /** the file is sent for signature: it is final, and no second run can start */
  signing?: SigningInfo;
  /** StoreDate */
  today: string;
}

export const contractRefOf = (key: string) => getFirestore().collection(ContractCollection).doc(key);
export const documentRefOf = (key: string) => getFirestore().collection(ContractDocumentCollection).doc(key);
export const documentsOf = (contract: DocData | undefined): ContractDocumentRef[] =>
  (Array.isArray(contract?.['documents']) ? contract['documents'] as ContractDocumentRef[] : []);
const notFound = () => new HttpsError('not-found', `${CF}: contract not found`);

/** The generated file of a contract with its earlier versions, newest first. */
export async function loadGeneratedChain(
  contract: DocData, read: ReadDocuments = (...refs) => getFirestore().getAll(...refs),
): Promise<ChainDoc[]> {
  const refs = documentsOf(contract);
  const docs = new Map<string, ChainDoc>();
  let keys = refs.map((ref) => ref.docKey);
  // one step reads the next earlier version of all files at once
  for (let step = 0; step < MAX_CHAIN_STEPS; step++) {
    keys = [...new Set(keys)].filter((key) => isRecordKey(key) && !docs.has(key));
    if (keys.length === 0) break;
    const found = (await read(...keys.map(documentRefOf))).filter((snap) => snap.exists).map(toChainDoc);
    found.forEach((doc) => docs.set(doc.okey, doc));
    keys = found.map((doc) => doc.priorVersionKey);
  }
  return findGeneratedChain(refs, docs);
}

/** Old documents lack the newer fields. */
function toChainDoc(snap: DocumentSnapshot): ChainDoc {
  const data = snap.data() ?? {};
  return {
    okey: snap.id,
    priorVersionKey: String(data['priorVersionKey'] ?? ''),
    version: String(data['version'] ?? ''),
    mimeType: String(data['mimeType'] ?? ''),
    ...(data['generated'] && { generated: data['generated'] as GeneratedInfo }),
    ...(data['signing'] && { signing: data['signing'] as SigningInfo }),
  };
}

export async function readSavedState({ contractKey, docKey }: SaveTarget, read: ReadDocuments): Promise<SavedState> {
  const [contract, document] = (await read(contractRefOf(contractKey), documentRefOf(docKey))).map((snap) => snap.data());
  return { contract, document, chain: contract ? await loadGeneratedChain(contract, read) : [] };
}

/** `repeated`: this very document is already saved. Refuses what must not be saved. */
export function checkSave({ contract, document, chain }: SavedState, { tenantId, contractKey, baseDocKey, base }: SaveTarget): 'new' | 'repeated' {
  const tenants = contract?.['tenants'];
  if (contract && !(Array.isArray(tenants) && tenants.includes(tenantId))) throw notFound();
  if (document) {
    if (!contract || document['contractKey'] !== contractKey) throw notFound();
    return 'repeated';
  }
  if (!baseDocKey) {
    if (contract) throw refusal('aborted', 'contract-changed');
    return 'new';
  }
  if (!contract) throw notFound();
  const head = chain[0];
  const isSameContract = contract['isArchived'] !== true && head?.okey === baseDocKey && !!base && isSameBase(base, contract);
  if (!isSameContract) throw refusal('aborted', 'contract-changed');
  const block = versionBlock(documentsOf(contract).find((ref) => ref.docKey === head.okey), head);
  if (block) throw refusal('failed-precondition', block);
  return 'new';
}

/**
 * Adds the document to its contract, which is created when no version is named. Of an existing contract, only the
 * standard fields and the two parties of the document change, and the terms that its type does not have are deleted.
 * Writes only: `args.saved` was read before.
 */
export function saveGeneratedDocument(tx: Transaction, args: SaveArgs): 'saved' | 'repeated' {
  const { saved, tenantId, contractKey, docKey, baseDocKey, standard, generated, file, signing, today } = args;
  if (checkSave(saved, args) === 'repeated') return 'repeated';

  // a stored contract may lack newer fields
  const current: ContractModel = { ...new ContractModel(tenantId), ...saved.contract, okey: contractKey };
  const { name, contractType, contractNumber, startDate, endDate, confidentiality } = standard;
  const ref: ContractDocumentRef = { docKey, role: 'contract', title: name, docState: signing ? 'final' : 'draft',
    // the file for the signature names the addresses of the signers, so it is shared with the members only by hand
    ...(signing && { sharedWithMembers: false }),
  };
  const { okey: _okey, ...next } = applyDerivedFields(withoutForeignTerms({
    ...current, name, contractType, contractNumber, startDate, endDate, confidentiality,
    parties: replaceParties(current.parties, lastGenerated(saved.chain)?.generated, generated),
    documents: upsertDocumentRef(documentsOf(saved.contract), ref, baseDocKey),
  }), today);
  void _okey;

  const document = buildContractDocument({
    ...file, contractKey, title: name, priorVersionKey: baseDocKey, version: nextVersionOf(saved.chain[0]),
  }, next, today);
  tx.create(documentRefOf(docKey), { ...document, generated, ...(signing && { signing }) });
  if (saved.contract) {
    // the terms of a former type would still count, for example in the list of loans
    const { contract } = saved;
    const dropped = (['loan', 'subscription'] as const).filter((field) => contract[field] !== undefined && next[field] === undefined);
    const { parties, documents, partyPersonKeys, isStrictlyConfidential, nextDeadline, nextDeadlineKind, index } = next;
    tx.update(contractRefOf(contractKey), {
      name, contractType, contractNumber, startDate, endDate, confidentiality,
      parties, documents, partyPersonKeys, isStrictlyConfidential, nextDeadline, nextDeadlineKind, index,
      ...Object.fromEntries(dropped.map((field) => [field, FieldValue.delete()])),
    });
  } else {
    // Firestore takes no `undefined`
    tx.create(contractRefOf(contractKey), Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)));
  }
  return 'saved';
}

/** Deletes the file of an attempt, unless its document names it: the answer to a successful commit can get lost. */
export async function discardFile(path: string, docKey: string): Promise<void> {
  try {
    if ((await documentRefOf(docKey).get()).get('fullPath') === path) return;
    await privateBucket().file(path).delete({ ignoreNotFound: true });
  } catch {
    logger.warn(`${CF}: could not remove an unused file of ${docKey}`);
  }
}

// ──────────────────────────────────────────
// Callable
// ──────────────────────────────────────────

export const PREVIEW_URL_TTL_MS = 10 * 60 * 1000;
export const MIN_INTERVAL_MS = 3000;

/** Renders a contract from a template with form fields, as a preview or saved in a contract (spec 1.246). */
export const generateContractDocument = onSecureCall<GenerateContractRequest, GenerateContractResponse>('generateContractDocument', {
  region: 'europe-west6',
  enforceAppCheck: true,
  memory: '2GiB',
  timeoutSeconds: 120,
  minInstances: 0,
  maxInstances: 10,
  concurrency: 1,
}, async (request) => {
  const viewer = await loadViewer(request, CF);
  if (!canWriteContracts(viewer)) throw new HttpsError('permission-denied', `${CF}: treasurer or admin only`);
  const uid = request.auth?.uid ?? '';
  const data = request.data ?? {};
  const baseDocKey = data.baseDocKey ?? '';
  if (baseDocKey !== '' && !isRecordKey(baseDocKey)) throw new HttpsError('invalid-argument', `${CF}: baseDocKey`);
  if (data.purpose === 'preview' && ['pdf', 'docx'].includes(data.format)) return previewDocument(data, data.format, baseDocKey, viewer, uid);
  if (data.purpose === 'save') {
    const base = baseDocKey ? data.base : undefined;
    if (baseDocKey && !isContractBase(base)) throw new HttpsError('invalid-argument', `${CF}: base`);
    const target = { tenantId: viewer.tenantId, contractKey: String(data.contractKey ?? ''), docKey: String(data.docKey ?? ''), baseDocKey, base };
    return saveDocument(data, target, viewer, uid);
  }
  throw new HttpsError('invalid-argument', `${CF}: purpose or format`);
});

/** One file per user and format, replaced each time. Nothing is saved in Firestore. */
async function previewDocument(
  input: GenerateInput, format: 'pdf' | 'docx', baseDocKey: string, viewer: ContractCaller, uid: string,
): Promise<GenerateContractResponse> {
  const { tenantId } = viewer;
  let base: DocData | undefined;
  if (baseDocKey) {
    base = (await documentRefOf(baseDocKey).get()).data();
    if (!base) throw notFound();
    await loadWritableContract(viewer, String(base['contractKey'] ?? ''), CF);
  }
  await checkRateLimit(uid, false, { scope: 'contract-preview', minIntervalMs: MIN_INTERVAL_MS });

  const { payload, missingAddress, missingEmail } = await prepareContractDocument(input, tenantId, {
    patterns: format === 'docx' ? 'available' : 'none', documentVersion: nextVersionOf(base), today: getTodayStr(),
  }, firestoreGenerateDeps());
  const path = `tenant/${tenantId}/contract-previews/${uid}.${format}`;
  await render(input, payload, format, path, uid, tenantId);
  // the name of the contract often names the recipient, and a link ends up in logs: the wizard names the file it saves
  const [url] = await privateBucket().file(path).getSignedUrl({
    version: 'v4', action: 'read', expires: Date.now() + PREVIEW_URL_TTL_MS, responseDisposition: `inline; filename="contract.${format}"`,
  });
  return { url, missingAddress, missingEmail };
}

async function saveDocument(input: GenerateInput, target: SaveTarget, viewer: ContractCaller, uid: string): Promise<GenerateContractResponse> {
  const { tenantId, contractKey, docKey, baseDocKey } = target;
  const path = savedPath(target);
  if (baseDocKey || (await contractRefOf(contractKey).get()).exists) await loadWritableContract(viewer, contractKey, CF);
  // decided once more in the transaction; here it saves the rendering, and a repeated request does not wait
  const before = await readSavedState(target, (...refs) => getFirestore().getAll(...refs));
  if (checkSave(before, target) === 'repeated') return { contractKey, docKey, missingAddress: [], missingEmail: [] };
  await checkRateLimit(uid, false, { scope: 'contract-save', minIntervalMs: MIN_INTERVAL_MS });

  const today = getTodayStr();
  const { payload, generated, missingAddress, missingEmail } = await prepareContractDocument(input, tenantId, {
    patterns: 'none', documentVersion: nextVersionOf(before.chain[0]), today,
  }, firestoreGenerateDeps());
  try {
    await render(input, payload, 'pdf', path, uid, tenantId);
    const [content] = await privateBucket().file(path).download();
    const hash = createHash('sha256').update(content).digest('hex');
    const outcome = await getFirestore().runTransaction(async (tx) => {
      const saved = await readSavedState(target, (...refs) => tx.getAll(...refs));
      return saveGeneratedDocument(tx, {
        ...target, saved, standard: input.standard, generated, today,
        file: { path, mimeType: 'application/pdf', size: content.length, hash, authorKey: viewer.personKey },
      });
    });
    if (outcome === 'repeated') await discardFile(path, docKey);
    logger.info(`${CF}: ${outcome} ${docKey} in contract ${contractKey} (tenant ${tenantId})`);
  } catch (error) {
    await discardFile(path, docKey);
    throw error;
  }
  return { contractKey, docKey, missingAddress, missingEmail };
}

/** A new path for every attempt; refuses keys that cannot be part of one. */
export function savedPath({ tenantId, contractKey, docKey }: SaveTarget): string {
  try {
    return contractDocumentPath(tenantId, contractKey, docKey, 'contract.pdf', randomUUID());
  } catch {
    throw new HttpsError('invalid-argument', `${CF}: contractKey or docKey`);
  }
}

/** Renders the version of the template that `prepareContractDocument` has checked. `overrides` replaces what the renderer would read itself. */
export async function render(
  input: GenerateInput, payload: Record<string, unknown>, outputFormat: 'pdf' | 'docx', path: string, uid: string, tenantId: string,
  overrides?: RenderOverrides,
): Promise<void> {
  const { templateKey: templateId, templateVersion } = input;
  await renderDocument({ templateId, templateVersion, payload, options: { outputFormat } }, uid, tenantId, { bucket: privateBucket(), path }, undefined, overrides);
}
