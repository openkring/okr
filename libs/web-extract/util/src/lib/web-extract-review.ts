import { AddressModel } from '@okr/shared-models';
import { addressIdentity, addressValueKey } from '@okr/shared-util-core';
import { ExistingOrg, ExistingPerson, normalizeName } from '@okr/vcard-util';

import { hasSourceBlock } from './web-extract-notes';
import { ExtractedAddress, ExtractedPerson, WebExtraction } from './web-extract.types';

/* ---------------------------------------------------------------- what is stored */

/** The stored state of one person or organisation, as far as the review compares against it. */
export interface StoredDetail {
  /** date of birth or of foundation, '' = missing */
  date: string;
  addresses: AddressModel[];
  notes: string;
  /** no avatar yet, and a person does not object to pictures */
  mayHaveImage: boolean;
}

export interface ReviewSubject extends StoredDetail {
  kind: 'person' | 'org';
  key: string;
  name: string;
  /** org only */
  orgType: string;
  /** the stored web address the run started from */
  url: string;
}

export interface StoredData {
  /** persons and organisations of this tenant only */
  persons: ExistingPerson[];
  orgs: ExistingOrg[];
  /** details of the persons that share a name with a listed person, by person key */
  details: Record<string, StoredDetail>;
  /** existing relationships as pairKey() */
  work: ReadonlySet<string>;
  memberships: ReadonlySet<string>;
  /** undirected, as personalPairKey() */
  personal: ReadonlySet<string>;
  /** the tenant's own organisation; a membership there goes through member admission */
  defaultOrgKey: string;
}

/** person → organisation */
export const pairKey = (personKey: string, orgKey: string): string => `${personKey}|${orgKey}`;
export const personalPairKey = (a: string, b: string): string => [a, b].sort().join('|');

/* ---------------------------------------------------------------- what is proposed */

export type MatchChoice = 'link' | 'create' | 'skip';

export interface ReviewMatch {
  certainty: 'certain' | 'uncertain' | 'new';
  candidates: { key: string; name: string }[];
  choice: MatchChoice;
  /** the linked candidate; '' unless choice is 'link' */
  key: string;
}

export type ReviewField =
  | { id: string; checked: boolean; kind: 'date' | 'summary' | 'movedTo'; value: string }
  | { id: string; checked: boolean; kind: 'address'; address: ExtractedAddress }
  | { id: string; checked: boolean; kind: 'image'; imageUrls: string[] };

/** A value that differs from the stored one; shown, never saved. */
export interface ReviewHint { kind: 'date' | 'postal'; stored: string; found: string }

export interface ReviewRelation {
  id: string;
  checked: boolean;
  kind: 'work' | 'membership' | 'personal';
  /** name of the organisation or of the relative */
  name: string;
  firstName: string;
  lastName: string;
  /** function, or the word for a relative */
  role: string;
  /** StoreDate or '' */
  from: string;
  match: ReviewMatch;
}

export interface ReviewPerson {
  id: string;
  checked: boolean;
  match: ReviewMatch;
  found: ExtractedPerson;
  fields: ReviewField[];
  hints: ReviewHint[];
  /** undefined = not offered */
  work?: { checked: boolean };
  membership?: { checked: boolean };
}

export interface WebExtractReview {
  fields: ReviewField[];
  hints: ReviewHint[];
  relations: ReviewRelation[];
  persons: ReviewPerson[];
  personsCut: number;
}

/* ---------------------------------------------------------------- fields */

const asAddress = (found: ExtractedAddress): Partial<AddressModel> => ({
  addressChannel: found.channel,
  email: found.channel === 'email' ? found.value : '',
  phone: found.channel === 'phone' ? found.value : '',
  url: found.channel === 'web' ? found.value : '',
  streetName: found.streetName, streetNumber: found.streetNumber, zipCode: found.zipCode, city: found.city, countryCode: found.countryCode,
});

/** The address row to save for a found address. */
export function toAddressModel(found: ExtractedAddress, tenantId: string, parentKey: string, usage: 'home' | 'work'): AddressModel {
  return Object.assign(new AddressModel(tenantId), asAddress(found), { parentKey, addressUsage: usage });
}

export const addressKeyOf = (address: Partial<AddressModel>): string => addressIdentity(address) ?? addressValueKey(address);

/** The found addresses the stored ones do not cover. A postal address is offered only where there is none (a move is 1.164). */
export function missingExtracted(found: ExtractedAddress[], stored: AddressModel[]): ExtractedAddress[] {
  const active = stored.filter((a) => !a.isArchived);
  const known = new Set(active.map(addressKeyOf));
  let hasPostal = active.some((a) => a.addressChannel === 'postal');
  return found.filter((address) => {
    if (address.channel === 'postal') {
      if (hasPostal) return false;
      hasPostal = true;
      return true;
    }
    const key = addressKeyOf(asAddress(address));
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
}

type PostalParts = Pick<ExtractedAddress, 'streetName' | 'streetNumber' | 'zipCode' | 'city'>;
export function postalLine(a: PostalParts): string {
  return [`${a.streetName} ${a.streetNumber}`.trim(), `${a.zipCode} ${a.city}`.trim()].filter(Boolean).join(', ');
}

type Found = Pick<ExtractedPerson, 'addresses' | 'summary' | 'imageUrls'> & { date: string };

function buildFields(id: string, found: Found, url: string, imageChecked: boolean, stored?: StoredDetail): { fields: ReviewField[]; hints: ReviewHint[] } {
  const fields: ReviewField[] = [];
  const hints: ReviewHint[] = [];
  if (found.date && !stored?.date) fields.push({ id: `${id}.date`, checked: true, kind: 'date', value: found.date });
  else if (found.date && found.date !== stored?.date) hints.push({ kind: 'date', stored: stored?.date ?? '', found: found.date });

  missingExtracted(found.addresses, stored?.addresses ?? [])
    .forEach((address, i) => fields.push({ id: `${id}.address.${i}`, checked: true, kind: 'address', address }));
  const postal = (stored?.addresses ?? []).find((a) => a.addressChannel === 'postal' && !a.isArchived && a.isFavorite)
    ?? (stored?.addresses ?? []).find((a) => a.addressChannel === 'postal' && !a.isArchived);
  const foundPostal = found.addresses.find((a) => a.channel === 'postal');
  // compared by street and place: a stored row linked to the address register has another identity than the plain text
  if (postal && foundPostal && addressKeyOf({ ...postal, locationKey: '' }) !== addressKeyOf(asAddress(foundPostal))) {
    hints.push({ kind: 'postal', stored: postalLine(postal), found: postalLine(foundPostal) });
  }

  if (found.summary && !hasSourceBlock(stored?.notes ?? '', url, found.summary)) {
    fields.push({ id: `${id}.summary`, checked: true, kind: 'summary', value: found.summary });
  }
  if (found.imageUrls.length > 0 && (stored?.mayHaveImage ?? true)) {
    fields.push({ id: `${id}.image`, checked: imageChecked, kind: 'image', imageUrls: found.imageUrls });
  }
  return { fields, hints };
}

/* ---------------------------------------------------------------- matching */

const fullName = (p: { firstName: string; lastName: string }): string => `${p.firstName} ${p.lastName}`.trim();

/** The tenant's persons with exactly this name. */
export function personsByName(name: { firstName: string; lastName: string }, persons: ExistingPerson[]): ExistingPerson[] {
  const wanted = normalizeName(fullName(name));
  return persons.filter((p) => normalizeName(fullName(p)) === wanted);
}

function sharesContact(found: ExtractedPerson, person: ExistingPerson): boolean {
  const known = new Set([
    ...person.emails.map((email) => addressKeyOf({ addressChannel: 'email', email })),
    ...person.phones.map((phone) => addressKeyOf({ addressChannel: 'phone', phone })),
  ]);
  return found.addresses.some((a) => (a.channel === 'email' || a.channel === 'phone') && known.has(addressKeyOf(asAddress(a))));
}

/** `certainKeys`: the candidates something besides the name speaks for. Two of them identify nobody. */
function toMatch(candidates: { key: string; name: string }[], certainKeys: string[]): ReviewMatch {
  if (candidates.length === 0) return { certainty: 'new', candidates, choice: 'create', key: '' };
  if (certainKeys.length === 1) return { certainty: 'certain', candidates, choice: 'link', key: certainKeys[0] };
  return { certainty: 'uncertain', candidates, choice: 'skip', key: '' };
}

function matchListedPerson(found: ExtractedPerson, subject: ReviewSubject, stored: StoredData): ReviewMatch {
  const persons = personsByName(found, stored.persons);
  const certain = persons.filter((p) => {
    const pair = pairKey(p.okey, subject.key);
    return stored.work.has(pair) || stored.memberships.has(pair) || sharesContact(found, p);
  });
  return toMatch(persons.map((p) => ({ key: p.okey, name: fullName(p) })), certain.map((p) => p.okey));
}

/** A website names an organisation without its address, so the name alone never makes the match certain. */
function matchOrg(name: string, stored: StoredData): ReviewMatch {
  const orgs = stored.orgs.filter((o) => normalizeName(o.name) === normalizeName(name));
  return toMatch(orgs.map((o) => ({ key: o.okey, name: o.name })), []);
}

/* ---------------------------------------------------------------- building the review */

const ASSOCIATION_TYPES = ['association', 'party'];

/** What can be proposed for a listed person, given whom the row stands for. */
function buildListedPerson(id: string, found: ExtractedPerson, match: ReviewMatch, subject: ReviewSubject, stored: StoredData): ReviewPerson {
  const { fields, hints } = buildFields(id, { ...found, date: found.dateOfBirth }, subject.url, false, match.key ? stored.details[match.key] : undefined);
  const pair = pairKey(match.key, subject.key);
  const offersMembership = found.isMember && ASSOCIATION_TYPES.includes(subject.orgType) && subject.key !== stored.defaultOrgKey;
  return {
    id, found, match, fields, hints,
    checked: match.choice === 'link',
    work: match.key && stored.work.has(pair) ? undefined : { checked: true },
    membership: !offersMembership || (match.key && stored.memberships.has(pair)) ? undefined : { checked: true },
  };
}

function buildRelations(extraction: WebExtraction, subject: ReviewSubject, stored: StoredData): ReviewRelation[] {
  const relations: ReviewRelation[] = [];
  const seen = new Set<string>();
  const add = (kind: ReviewRelation['kind'], name: string, rest: Pick<ReviewRelation, 'firstName' | 'lastName' | 'role' | 'from'>, match: ReviewMatch): void => {
    const id = `${kind}.${normalizeName(name)}`;
    if (seen.has(id)) return;
    seen.add(id);
    relations.push({ id, kind, name, ...rest, match, checked: match.choice === 'link' });
  };
  const ownClub = normalizeName(stored.orgs.find((o) => o.okey === stored.defaultOrgKey)?.name);

  for (const link of extraction.work) {
    const match = matchOrg(link.orgName, stored);
    if (match.candidates.some((c) => stored.work.has(pairKey(subject.key, c.key)))) continue;
    add('work', link.orgName, { firstName: '', lastName: '', role: link.role, from: link.from }, match);
  }
  for (const link of extraction.memberships) {
    if (ownClub && normalizeName(link.orgName) === ownClub) continue;
    const match = matchOrg(link.orgName, stored);
    if (match.candidates.some((c) => stored.memberships.has(pairKey(subject.key, c.key)))) continue;
    add('membership', link.orgName, { firstName: '', lastName: '', role: link.role, from: link.from }, match);
  }
  for (const relative of extraction.relatives) {
    const name = fullName(relative);
    if (normalizeName(name) === normalizeName(subject.name)) continue;
    const persons = personsByName(relative, stored.persons);
    if (persons.some((p) => stored.personal.has(personalPairKey(subject.key, p.okey)))) continue;
    // a relative is named without contact data, so the name alone never makes the match certain
    const match = toMatch(persons.map((p) => ({ key: p.okey, name: fullName(p) })), []);
    add('personal', name, { firstName: relative.firstName, lastName: relative.lastName, role: relative.relation, from: '' }, match);
  }
  return relations;
}

/** Nothing on the row would be saved: a known person whose data and relationships are all there. */
function isComplete(person: ReviewPerson): boolean {
  return person.match.certainty === 'certain' && person.fields.length === 0 && person.hints.length === 0 && !person.work && !person.membership;
}

/** Compares what the website says with what is stored and proposes the difference (spec 1.230 §6). */
export function buildReview(extraction: WebExtraction, subject: ReviewSubject, stored: StoredData): WebExtractReview {
  const { fields, hints } = buildFields('subject', extraction, subject.url, subject.kind === 'org', subject);
  const webKey = (url: string): string => addressKeyOf({ addressChannel: 'web', url });
  const moved = extraction.movedTo && webKey(extraction.movedTo) !== webKey(subject.url) ? extraction.movedTo : '';
  // the address itself replaces the stored one; it is not offered a second time as a further address
  const own = fields.filter((f) => f.kind !== 'address' || f.address.channel !== 'web' || !moved || webKey(f.address.value) !== webKey(moved));
  if (moved) own.unshift({ id: 'subject.movedTo', checked: false, kind: 'movedTo', value: moved });

  const matches = extraction.persons.map((found) => matchListedPerson(found, subject, stored));
  // two listed persons that both look like one stored person: the user decides who is who
  const linked = matches.map((m) => m.key).filter(Boolean);
  const persons = extraction.persons.map((found, i) => {
    const match = matches[i];
    const isContested = !!match.key && linked.filter((key) => key === match.key).length > 1;
    return buildListedPerson(`person.${i}`, found, isContested ? { ...match, certainty: 'uncertain', choice: 'skip', key: '' } : match, subject, stored);
  }).filter((person) => !isComplete(person));

  return { fields: own, hints, relations: buildRelations(extraction, subject, stored), persons, personsCut: extraction.personsCut };
}

/** The same row after the user decided whom it stands for; what is missing depends on that person. */
export function withPersonChoice(person: ReviewPerson, choice: MatchChoice, key: string, subject: ReviewSubject, stored: StoredData): ReviewPerson {
  const match: ReviewMatch = { ...person.match, choice, key: choice === 'link' ? key : '' };
  return { ...buildListedPerson(person.id, person.found, match, subject, stored), checked: choice !== 'skip' };
}

/* ---------------------------------------------------------------- reading the review */

export const isEmptyReview = (review: WebExtractReview): boolean =>
  review.fields.length + review.hints.length + review.relations.length + review.persons.length === 0;

const isActive = (row: { checked: boolean; match: ReviewMatch }): boolean => row.checked && row.match.choice !== 'skip';

/** The rows «Übernehmen» saves. */
export const activePersons = (review: WebExtractReview): ReviewPerson[] => review.persons.filter(isActive);
export const activeRelations = (review: WebExtractReview): ReviewRelation[] => review.relations.filter(isActive);

/** A ticked known person counts only when something on the row is ticked. */
function savesSomething(person: ReviewPerson): boolean {
  return person.match.choice === 'create' || person.fields.some((f) => f.checked) || !!person.work?.checked || !!person.membership?.checked;
}

export function hasSelection(review: WebExtractReview): boolean {
  return review.fields.some((f) => f.checked) || activeRelations(review).length > 0 || activePersons(review).some(savesSomething);
}

/** A person gets a new record: the user is reminded to inform them (Art. 19 revDSG). */
export function createsPerson(review: WebExtractReview): boolean {
  return activePersons(review).some((p) => p.match.choice === 'create')
    || activeRelations(review).some((r) => r.kind === 'personal' && r.match.choice === 'create');
}
