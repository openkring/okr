import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { AvatarService, UploadService } from '@okr/avatar-data-access';
import { newAvatarModel } from '@okr/avatar-util';
import { MembershipService } from '@okr/relationship-membership-data-access';
import { newMembershipForPerson } from '@okr/relationship-membership-util';
import { PersonalRelService } from '@okr/relationship-personal-rel-data-access';
import { WorkrelService } from '@okr/relationship-workrel-data-access';
import { DEFAULT_MCAT } from '@okr/shared-constants';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import {
  AddressCollection, AddressModel, CategoryCollection, CategoryItemModel, CategoryListModel, MembershipCollection, MembershipModel,
  OrgCollection, OrgModel, PersonalRelCollection, PersonalRelModel, PersonCollection, PersonModel, PrivacyUsage, UserModel,
  WorkrelCollection, WorkrelModel,
} from '@okr/shared-models';
import { convertDateFormatToString, DateFormat, getSystemQuery, getTodayStr } from '@okr/shared-util-core';
import { AddressService } from '@okr/subject-address-data-access';
import { SubjectChange } from '@okr/subject-address-util';
import { OrgService } from '@okr/subject-org-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import { normalizeName } from '@okr/vcard-util';
import {
  activePersons, activeRelations, missingExtracted, pairKey, personalPairKey, ReviewField, ReviewPerson, ReviewRelation,
  ReviewSubject, toAddressModel, toPersonalRelDraft, upsertSourceBlock, WEB_EXTRACT_I18N_KEYS, WebExtractI18n, WebExtractReview,
} from '@okr/web-extract-util';

const AVATAR_UPLOAD_TITLE = '@avatar/data-access.document.upload.avatar.title';
const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

/** Downloads the first usable picture of the candidates; undefined when none can be loaded. */
export type LoadImage = (imageUrls: string[]) => Promise<File | undefined>;

export interface SaveRequest {
  review: WebExtractReview;
  subject: ReviewSubject;
  /** the web address the run started from */
  address: AddressModel;
  tenantId: string;
  currentUser: UserModel | undefined;
  loadImage: LoadImage;
}

export interface SaveResult {
  saved: number;
  /** what could not be saved, in words the user recognises from the review */
  failures: string[];
  /** what changed on the subject's own record, for the edit form that may be open under the review */
  change: SubjectChange;
}

interface Target { kind: 'person' | 'org'; key: string; name: string }

/** One run: the request, the tally, and the relationships and organisations known so far. */
interface Run extends SaveRequest, SaveResult {
  work: Set<string>;
  memberships: Set<string>;
  personal: Set<string>;
  /** normalized name → key of an organisation this run created */
  newOrgs: Map<string, string>;
  /** the same for a relative; listed persons are already told apart by the function */
  newRelatives: Map<string, string>;
}

/**
 * Saves the ticked rows of the review (spec 1.230 §7). Subjects first, relationships second, every entry on its own: one
 * failure is named and the rest continues. Everything is compared again with the server right before it is written, so a
 * value entered by somebody else while the review was open stays as it is.
 */
@Injectable({ providedIn: 'root' })
export class WebExtractSaveService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly personService = inject(PersonService);
  private readonly orgService = inject(OrgService);
  private readonly addressService = inject(AddressService);
  private readonly workrelService = inject(WorkrelService);
  private readonly membershipService = inject(MembershipService);
  private readonly personalRelService = inject(PersonalRelService);
  private readonly avatarService = inject(AvatarService);
  private readonly uploadService = inject(UploadService);
  private readonly i18n = inject(I18nService).translateAll(WEB_EXTRACT_I18N_KEYS) as WebExtractI18n;

  public async save(request: SaveRequest): Promise<SaveResult> {
    const { review, subject, tenantId } = request;
    const [workrels, memberships, personalRels] = await Promise.all([
      this.firestoreService.getDataFromServerStrict<WorkrelModel>(WorkrelCollection, getSystemQuery(tenantId)),
      this.firestoreService.getDataFromServerStrict<MembershipModel>(MembershipCollection, getSystemQuery(tenantId)),
      this.firestoreService.getDataFromServerStrict<PersonalRelModel>(PersonalRelCollection, getSystemQuery(tenantId)),
    ]);
    const run: Run = {
      ...request, saved: 0, failures: [], change: {}, newOrgs: new Map(), newRelatives: new Map(),
      work: new Set(workrels.map((w) => pairKey(w.subjectKey, w.objectKey))),
      memberships: new Set(memberships.map((m) => pairKey(m.memberKey, m.orgKey))),
      personal: new Set(personalRels.map((r) => personalPairKey(r.subjectKey, r.objectKey))),
    };

    const target: Target = { kind: subject.kind, key: subject.key, name: subject.name };
    await this.saveFields(run, target, review.fields, subject.kind === 'person' ? 'home' : 'work');

    const personKeys = new Map<string, string>();
    for (const person of activePersons(review)) {
      const key = await this.saveListedPerson(run, person);
      if (key) personKeys.set(person.id, key);
    }

    for (const person of activePersons(review)) {
      const key = personKeys.get(person.id);
      if (key) await this.saveListedRelations(run, person, key);
    }
    for (const relation of activeRelations(review)) {
      await this.attempt(run, `${this.relationLabel(relation.kind)}: ${relation.name}`, () => this.saveRelation(run, relation));
    }
    return { saved: run.saved, failures: run.failures, change: run.change };
  }

  /** Runs one entry. `false` = nothing to do any more, which is neither saved nor failed. */
  private async attempt(run: Run, label: string, work: () => Promise<boolean>): Promise<void> {
    try {
      if (await work()) run.saved++;
    } catch (e) {
      console.error('WebExtractSaveService: could not save', label, e);
      run.failures.push(label);
    }
  }

  /* ---------------------------------------------------------------- persons and organisations */

  private async saveListedPerson(run: Run, person: ReviewPerson): Promise<string | undefined> {
    const name = `${person.found.firstName} ${person.found.lastName}`.trim();
    let key = person.match.key;
    if (person.match.choice === 'create') {
      key = '';
      await this.attempt(run, name, async () => {
        key = await this.createPerson(run, person.found.firstName, person.found.lastName);
        return true;
      });
    }
    if (!key) return undefined;
    await this.saveFields(run, { kind: 'person', key, name }, person.fields, 'work');
    return key;
  }

  private async createPerson(run: Run, firstName: string, lastName: string): Promise<string> {
    const person = new PersonModel(run.tenantId);
    person.firstName = firstName;
    person.lastName = lastName;
    return required(await this.personService.create(person, run.currentUser));
  }

  /** The ticked rows of one person or organisation. */
  private async saveFields(run: Run, target: Target, fields: ReviewField[], usage: 'home' | 'work'): Promise<void> {
    const ticked = fields.filter((f) => f.checked);
    if (ticked.length === 0) return;
    const parentKey = `${target.kind}.${target.key}`;
    let addresses: AddressModel[];
    try {
      addresses = await this.readAddresses(run.tenantId, parentKey);
    } catch (e) {
      // without the stored addresses nothing can be compared, so nothing of this subject is written
      console.error('WebExtractSaveService: could not read the addresses of', parentKey, e);
      run.failures.push(...ticked.map((f) => `${target.name}: ${this.fieldLabel(f, target.kind)}`));
      return;
    }
    for (const field of ticked) {
      await this.attempt(run, `${target.name}: ${this.fieldLabel(field, target.kind)}`, () => {
        switch (field.kind) {
          case 'date': return this.saveDate(run, target, field.value, addresses);
          case 'summary': return this.saveSummary(run, target, field.value);
          case 'movedTo': return this.saveMovedTo(run, field.value);
          case 'image': return this.saveImage(run, target, field.imageUrls);
          case 'address': return this.saveAddress(run, toAddressModel(field.address, run.tenantId, parentKey, usage),
            addresses, missingExtracted([field.address], addresses).length > 0);
        }
      });
    }
  }

  private readAddresses(tenantId: string, parentKey: string): Promise<AddressModel[]> {
    return this.firestoreService.getDataFromServerStrict<AddressModel>(AddressCollection,
      [...getSystemQuery(tenantId), { key: 'parentKey', operator: '==', value: parentKey }]);
  }

  private async saveDate(run: Run, target: Target, date: string, addresses: AddressModel[]): Promise<boolean> {
    if (target.kind === 'person') {
      if (addresses.some((a) => a.addressChannel === 'dob' && !!a.dob)) return false;
      await this.personService.syncSensitiveChannels(target.key, { dob: date }, run.currentUser);
      // the service does not report a refused write, so look
      const stored = await this.readAddresses(run.tenantId, `person.${target.key}`);
      if (!stored.some((a) => a.addressChannel === 'dob' && a.dob === date)) throw new Error('the date of birth was not stored');
      if (isSubject(run, target)) run.change.dateOfBirth = date;
      return true;
    }
    const org = required(await this.firestoreService.readModelOnce<OrgModel>(OrgCollection, target.key));
    if (org.dateOfFoundation) return false;
    org.dateOfFoundation = date;
    required(await this.orgService.update(org, run.currentUser));
    if (isSubject(run, target)) run.change.dateOfFoundation = date;
    return true;
  }

  private async saveSummary(run: Run, target: Target, summary: string): Promise<boolean> {
    const collection = target.kind === 'person' ? PersonCollection : OrgCollection;
    const stored = required(await this.firestoreService.readModelOnce<PersonModel | OrgModel>(collection, target.key));
    const today = convertDateFormatToString(getTodayStr(DateFormat.StoreDate), DateFormat.StoreDate, DateFormat.ViewDate);
    const notes = upsertSourceBlock(stored.notes ?? '', run.subject.url, today, summary);
    // only this field: the person document is shared with other tenants and may change meanwhile
    required(await this.firestoreService.updateFields(collection, target.key, { notes }));
    if (isSubject(run, target)) Object.assign(run.change, { notesBefore: stored.notes ?? '', notes });
    return true;
  }

  private async saveMovedTo(run: Run, url: string): Promise<boolean> {
    const stored = required(await this.firestoreService.readModelOnce<AddressModel>(AddressCollection, run.address.okey));
    if (stored.url !== run.address.url) return false;
    required(await this.addressService.update({ ...stored, url }, run.currentUser));
    return true;
  }

  private async saveAddress(run: Run, address: AddressModel, stored: AddressModel[], isMissing: boolean): Promise<boolean> {
    if (!isMissing) return false;
    // never displaces the main address of a channel
    address.isFavorite = !stored.some((a) => a.addressChannel === address.addressChannel);
    address.okey = required(await this.addressService.create(address, run.currentUser));
    stored.push(address);
    return true;
  }

  private async saveImage(run: Run, target: Target, imageUrls: string[]): Promise<boolean> {
    const avatarKey = `${target.kind}.${target.key}`;
    if ((await firstValueFrom(this.avatarService.read(avatarKey)))?.storagePath) return false;
    if (target.kind === 'person') {
      const person = required(await this.firestoreService.readModelOnce<PersonModel>(PersonCollection, target.key));
      if ((person.usageImages ?? PrivacyUsage.Public) !== PrivacyUsage.Public) return false;
    }
    const image = required(await run.loadImage(imageUrls));
    // a new name every time: the image server keeps serving an earlier picture stored under the same name
    const fileName = `website-${getTodayStr(DateFormat.StoreDateTime)}.${EXTENSION[image.type] ?? 'jpg'}`;
    const { storagePath } = newAvatarModel([run.tenantId], target.kind, target.key, fileName);
    required(await this.uploadService.uploadFile(image, storagePath, AVATAR_UPLOAD_TITLE));
    if (!(await this.avatarService.selectAvatar(avatarKey, storagePath))) throw new Error('the avatar was not changed');
    return true;
  }

  /* ---------------------------------------------------------------- relationships */

  private async saveListedRelations(run: Run, person: ReviewPerson, personKey: string): Promise<void> {
    const name = `${person.found.firstName} ${person.found.lastName}`.trim();
    if (person.work?.checked) {
      await this.attempt(run, `${name}: ${this.i18n.relation_work()}`, () => this.createWorkrel(run, personKey, run.subject.key, person.found.role, ''));
    }
    if (person.membership?.checked) {
      await this.attempt(run, `${name}: ${this.i18n.relation_membership()}`, () => this.createMembership(run, personKey, run.subject.key, person.found.role, ''));
    }
  }

  /** A relationship of the person whose web address was read. */
  private async saveRelation(run: Run, relation: ReviewRelation): Promise<boolean> {
    if (relation.kind === 'personal') return this.createPersonalRel(run, relation);
    const orgKey = relation.match.choice === 'link' ? relation.match.key : await this.createOrgOnce(run, relation.name);
    return relation.kind === 'work'
      ? this.createWorkrel(run, run.subject.key, orgKey, relation.role, relation.from)
      : this.createMembership(run, run.subject.key, orgKey, relation.role, relation.from);
  }

  /** The same new organisation may be named for work and for a membership. */
  private async createOrgOnce(run: Run, name: string): Promise<string> {
    const known = run.newOrgs.get(normalizeName(name));
    if (known) return known;
    const org = new OrgModel(run.tenantId);
    org.name = name;
    const key = required(await this.orgService.create(org, run.currentUser));
    run.newOrgs.set(normalizeName(name), key);
    return key;
  }

  /** The same relative may be named twice, or the relationship failed after the person was created. */
  private async createRelativeOnce(run: Run, relation: ReviewRelation): Promise<string> {
    const name = normalizeName(`${relation.firstName} ${relation.lastName}`);
    const key = run.newRelatives.get(name) ?? await this.createPerson(run, relation.firstName, relation.lastName);
    run.newRelatives.set(name, key);
    return key;
  }

  private async createWorkrel(run: Run, personKey: string, orgKey: string, role: string, from: string): Promise<boolean> {
    const pair = pairKey(personKey, orgKey);
    if (run.work.has(pair)) return false;
    const { person, org } = await this.readPair(personKey, orgKey);
    const workrel = new WorkrelModel(run.tenantId);
    workrel.subjectKey = personKey;
    workrel.subjectModelType = 'person';
    workrel.subjectName1 = person.lastName;
    workrel.subjectName2 = person.firstName;
    workrel.subjectType = person.gender;
    workrel.objectKey = orgKey;
    workrel.objectName = org.name;
    workrel.objectType = org.type;
    workrel.label = role;
    workrel.name = role;
    workrel.validFrom = from;
    required(await this.workrelService.create(workrel, run.currentUser));
    run.work.add(pair);
    return true;
  }

  private async createMembership(run: Run, personKey: string, orgKey: string, role: string, from: string): Promise<boolean> {
    const pair = pairKey(personKey, orgKey);
    if (run.memberships.has(pair)) return false;
    const { person, org } = await this.readPair(personKey, orgKey);
    const membership = newMembershipForPerson(person, orgKey, org.name, await this.readMembershipCategory(run.tenantId, org), from);
    membership.tenants = [run.tenantId]; // a person may be known in several tenants, this relationship is ours
    membership.orgFunction = role;
    required(await this.membershipService.create(membership, run.currentUser));
    run.memberships.add(pair);
    return true;
  }

  private async createPersonalRel(run: Run, relation: ReviewRelation): Promise<boolean> {
    const relativeKey = relation.match.choice === 'link' ? relation.match.key : await this.createRelativeOnce(run, relation);
    const pair = personalPairKey(run.subject.key, relativeKey);
    if (run.personal.has(pair)) return false;
    const [own, relative] = await Promise.all([this.readPerson(run.subject.key), this.readPerson(relativeKey)]);
    const draft = toPersonalRelDraft(relation.role);
    const [subject, object] = draft.relativeIsParent ? [relative, own] : [own, relative];
    const rel = new PersonalRelModel(run.tenantId);
    rel.subjectKey = subject.okey;
    rel.subjectFirstName = subject.firstName;
    rel.subjectLastName = subject.lastName;
    rel.subjectGender = subject.gender;
    rel.objectKey = object.okey;
    rel.objectFirstName = object.firstName;
    rel.objectLastName = object.lastName;
    rel.objectGender = object.gender;
    rel.type = draft.type;
    rel.label = draft.label;
    required(await this.personalRelService.create(rel, run.currentUser));
    run.personal.add(pair);
    return true;
  }

  private async readPerson(key: string): Promise<PersonModel> {
    return required(await this.firestoreService.readModelOnce<PersonModel>(PersonCollection, key));
  }

  private async readPair(personKey: string, orgKey: string): Promise<{ person: PersonModel; org: OrgModel }> {
    const person = await this.readPerson(personKey);
    const org = required(await this.firestoreService.readModelOnce<OrgModel>(OrgCollection, orgKey));
    return { person, org };
  }

  /** The active category of the organisation's own list, for its abbreviation in the membership history. */
  private async readMembershipCategory(tenantId: string, org: OrgModel): Promise<CategoryItemModel> {
    const lists = await this.firestoreService.getDataOnceStrict<CategoryListModel>(CategoryCollection, getSystemQuery(tenantId));
    const list = lists.find((l) => l.name === (org.membershipCategoryKey || 'mcat'));
    return list?.items?.find((item) => item.name === DEFAULT_MCAT) ?? new CategoryItemModel(DEFAULT_MCAT, '', 'A');
  }

  /* ---------------------------------------------------------------- labels */

  private relationLabel(kind: ReviewRelation['kind']): string {
    return this.i18n[`relation_${kind}`]();
  }

  private fieldLabel(field: ReviewField, kind: 'person' | 'org'): string {
    switch (field.kind) {
      case 'date': return kind === 'person' ? this.i18n.field_dateOfBirth() : this.i18n.field_dateOfFoundation();
      case 'image': return kind === 'person' ? this.i18n.field_portrait() : this.i18n.field_logo();
      case 'address': return this.i18n[`field_${field.address.channel}`]();
      default: return this.i18n[`field_${field.kind}`]();
    }
  }
}

/** The services answer undefined when a read or write failed; here that is an error to report. */
function required<T>(value: T | undefined): T {
  if (value === undefined || (value as unknown) === '') throw new Error('no result');
  return value;
}

function isSubject(run: Run, target: Target): boolean {
  return target.kind === run.subject.kind && target.key === run.subject.key;
}
