import { Injector } from '@angular/core';
import { of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@okr/avatar-data-access', () => ({ AvatarService: class {}, UploadService: class {} }));
vi.mock('@okr/relationship-membership-data-access', () => ({ MembershipService: class {} }));
vi.mock('@okr/relationship-personal-rel-data-access', () => ({ PersonalRelService: class {} }));
vi.mock('@okr/relationship-workrel-data-access', () => ({ WorkrelService: class {} }));
vi.mock('@okr/shared-data-access', () => ({ FirestoreService: class {} }));
vi.mock('@okr/shared-i18n', () => ({ I18nService: class {} }));
vi.mock('@okr/subject-address-data-access', () => ({ AddressService: class {} }));
vi.mock('@okr/subject-org-data-access', () => ({ OrgService: class {} }));
vi.mock('@okr/subject-person-data-access', () => ({ PersonService: class {} }));

import { AvatarService, UploadService } from '@okr/avatar-data-access';
import { MembershipService } from '@okr/relationship-membership-data-access';
import { PersonalRelService } from '@okr/relationship-personal-rel-data-access';
import { WorkrelService } from '@okr/relationship-workrel-data-access';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AddressModel, OrgModel, PersonModel, PrivacyUsage } from '@okr/shared-models';
import { AddressService } from '@okr/subject-address-data-access';
import { OrgService } from '@okr/subject-org-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import { ReviewMatch, ReviewPerson, ReviewRelation, ReviewSubject, WebExtractReview } from '@okr/web-extract-util';

import { SaveRequest, WebExtractSaveService } from './web-extract-save.service';

const TENANT = 'test';
const NEW: ReviewMatch = { certainty: 'new', candidates: [], choice: 'create', key: '' };
const noDetail = { date: '', addresses: [], notes: '', mayHaveImage: true };

type Doc = { okey: string; parentKey?: string };

describe('WebExtractSaveService', () => {
  let db: Record<string, Doc[]>;
  let order: string[];
  let service: WebExtractSaveService;
  let web: AddressModel;

  /** a create() that stores the model, so later reads see it */
  const creator = (collection: string) => vi.fn(async (model: Doc) => {
    const okey = `${collection}-${db[collection].length + 1}`;
    db[collection].push({ ...model, okey });
    order.push(collection);
    return okey as string | undefined;
  });
  const persons = { create: creator('persons'), syncSensitiveChannels: vi.fn() };
  const orgs = { create: creator('orgs'), update: vi.fn() };
  const addresses = { create: creator('addresses'), update: vi.fn() };
  const workrels = { create: creator('workrels') };
  const memberships = { create: creator('memberships') };
  const personalRels = { create: creator('personal-rels') };
  const avatar = { read: vi.fn(), selectAvatar: vi.fn() };
  const upload = { uploadFile: vi.fn() };
  const firestore = {
    getDataFromServerStrict: vi.fn(async (collection: string, query: { key: string; value: unknown }[]) => {
      const parentKey = query.find((q) => q.key === 'parentKey')?.value;
      return (db[collection] ?? []).filter((d) => !parentKey || d.parentKey === parentKey);
    }),
    getDataOnceStrict: vi.fn(async () => []),
    readModelOnce: vi.fn(async (collection: string, key: string) => (db[collection] ?? []).find((d) => d.okey === key)),
    updateFields: vi.fn(),
  };

  const person = (okey: string, lastName: string): PersonModel => Object.assign(new PersonModel(TENANT), { okey, firstName: 'Anna', lastName });
  const org = (okey: string, name: string): OrgModel => Object.assign(new OrgModel(TENANT), { okey, name });
  const review = (patch: Partial<WebExtractReview>): WebExtractReview => ({ fields: [], hints: [], relations: [], persons: [], personsCut: 0, ...patch });
  const relation = (patch: Partial<ReviewRelation>): ReviewRelation => ({
    id: 'r', checked: true, kind: 'work', name: 'Muster AG', firstName: '', lastName: '', role: 'Leiterin', from: '', match: NEW, ...patch,
  });
  const listed = (patch: Partial<ReviewPerson>): ReviewPerson => ({
    id: 'p', checked: true, match: NEW, fields: [], hints: [], work: { checked: true },
    found: { firstName: 'Beat', lastName: 'Neu', role: 'Präsident', isMember: false, dateOfBirth: '', addresses: [], summary: '', imageUrls: [] },
    ...patch,
  });
  const ofPerson: ReviewSubject = { ...noDetail, kind: 'person', key: 'anna', name: 'Anna Muster', orgType: '', url: 'https://anna.example' };
  const ofOrg: ReviewSubject = { ...noDetail, kind: 'org', key: 'verein', name: 'Verein', orgType: 'association', url: 'https://verein.example' };

  const save = (subject: ReviewSubject, patch: Partial<WebExtractReview>, loadImage: SaveRequest['loadImage'] = async () => undefined) =>
    service.save({ review: review(patch), subject, address: web, tenantId: TENANT, currentUser: undefined, loadImage });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    order = [];
    web = Object.assign(new AddressModel(TENANT), { okey: 'web1', addressChannel: 'web', url: 'https://anna.example', parentKey: 'person.anna' });
    db = {
      persons: [person('anna', 'Muster')], orgs: [org('verein', 'Verein')], addresses: [web],
      workrels: [], memberships: [], 'personal-rels': [], categories: [],
    };
    persons.syncSensitiveChannels.mockImplementation(async (key: string, { dob }: { dob: string }) => {
      db['addresses'].push(Object.assign(new AddressModel(TENANT), { okey: 'dob1', addressChannel: 'dob', dob, parentKey: `person.${key}` }));
    });
    orgs.update.mockImplementation(async (o: OrgModel) => o.okey);
    addresses.update.mockImplementation(async (a: AddressModel) => a.okey);
    firestore.updateFields.mockImplementation(async (_collection: string, key: string) => key);
    avatar.read.mockReturnValue(of(undefined));
    avatar.selectAvatar.mockResolvedValue(true);
    upload.uploadFile.mockResolvedValue('https://cdn.example/x.jpg');
    const i18n = { translateAll: (keys: Record<string, string>) => Object.fromEntries(Object.keys(keys).map((k) => [k, () => k])) };
    service = Injector.create({
      providers: [
        { provide: WebExtractSaveService, useClass: WebExtractSaveService, deps: [] },
        { provide: FirestoreService, useValue: firestore }, { provide: PersonService, useValue: persons },
        { provide: OrgService, useValue: orgs }, { provide: AddressService, useValue: addresses },
        { provide: WorkrelService, useValue: workrels }, { provide: MembershipService, useValue: memberships },
        { provide: PersonalRelService, useValue: personalRels }, { provide: AvatarService, useValue: avatar },
        { provide: UploadService, useValue: upload }, { provide: I18nService, useValue: i18n },
      ],
    }).get(WebExtractSaveService);
  });

  it('creates listed persons before their relationships', async () => {
    const result = await save(ofOrg, { persons: [listed({ id: 'p1' }), listed({ id: 'p2' })] });
    expect(order).toEqual(['persons', 'persons', 'workrels', 'workrels']);
    expect(workrels.create.mock.calls[0][0]).toMatchObject({ subjectKey: 'persons-2', objectKey: 'verein', objectName: 'Verein', label: 'Präsident', validFrom: '' });
    expect(result).toMatchObject({ saved: 4, failures: [] });
  });

  it('creates an organisation named twice only once', async () => {
    await save(ofPerson, { relations: [relation({ id: 'a' }), relation({ id: 'b', kind: 'membership', name: 'muster ag' })] });
    expect(orgs.create).toHaveBeenCalledTimes(1);
    expect(workrels.create.mock.calls[0][0]).toMatchObject({ subjectKey: 'anna', objectKey: 'orgs-2' });
    expect(memberships.create.mock.calls[0][0]).toMatchObject({ memberKey: 'anna', orgKey: 'orgs-2', dateOfEntry: '', tenants: [TENANT] });
  });

  it('creates a relative named twice only once', async () => {
    const relative = { kind: 'personal' as const, name: 'Beat Neu', firstName: 'Beat', lastName: 'Neu', role: 'Bruder' };
    await save(ofPerson, { relations: [relation({ ...relative, id: 'a' }), relation({ ...relative, id: 'b', firstName: 'beat' })] });
    expect(persons.create).toHaveBeenCalledTimes(1);
    expect(personalRels.create).toHaveBeenCalledTimes(1);
  });

  it('creates no second relationship for the same pair', async () => {
    db['workrels'].push({ okey: 'w1', subjectKey: 'anna', objectKey: 'verein' } as Doc);
    const result = await save(ofPerson, { relations: [relation({ match: { certainty: 'certain', candidates: [], choice: 'link', key: 'verein' } })] });
    expect(workrels.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({ saved: 0, failures: [] });
  });

  it('keeps a date of birth somebody entered while the review was open', async () => {
    db['addresses'].push(Object.assign(new AddressModel(TENANT), { okey: 'd', addressChannel: 'dob', dob: '19700101', parentKey: 'person.anna' }));
    const result = await save(ofPerson, { fields: [{ id: 'f', checked: true, kind: 'date', value: '19800202' }] });
    expect(persons.syncSensitiveChannels).not.toHaveBeenCalled();
    expect(result).toMatchObject({ saved: 0, failures: [] });
  });

  it('keeps a date of foundation somebody entered while the review was open', async () => {
    (db['orgs'][0] as OrgModel).dateOfFoundation = '19000101';
    await save(ofOrg, { fields: [{ id: 'f', checked: true, kind: 'date', value: '19110101' }] });
    expect(orgs.update).not.toHaveBeenCalled();
  });

  it('reports what changed on the subject, and nothing of a listed person', async () => {
    firestore.updateFields.mockResolvedValue('ok');
    const summary = (value: string) => ({ id: value, checked: true, kind: 'summary' as const, value });
    const { change } = await save(ofOrg, { fields: [summary('Ruderclub')], persons: [listed({ fields: [summary('Präsident')] })] });
    expect(change.notesBefore).toBe('');
    expect(change.notes).toContain('Ruderclub');
    expect(change.notes).not.toContain('Präsident');
  });

  it('names a date of birth that was refused', async () => {
    persons.syncSensitiveChannels.mockResolvedValue(undefined);
    const result = await save(ofPerson, { fields: [{ id: 'f', checked: true, kind: 'date', value: '19800202' }] });
    expect(result).toMatchObject({ saved: 0, failures: ['Anna Muster: field_dateOfBirth'] });
  });

  it('names an entry that failed and saves the next one', async () => {
    workrels.create.mockResolvedValueOnce(undefined);
    const link = (key: string): ReviewMatch => ({ certainty: 'certain', candidates: [], choice: 'link', key });
    db['orgs'].push(org('zwei', 'Zwei'));
    const result = await save(ofPerson, { relations: [relation({ id: 'a', name: 'Verein', match: link('verein') }), relation({ id: 'b', name: 'Zwei', match: link('zwei') })] });
    expect(result).toMatchObject({ saved: 1, failures: ['relation_work: Verein'] });
  });

  it('leaves out what is not ticked', async () => {
    const result = await save(ofOrg, {
      fields: [{ id: 'f', checked: false, kind: 'date', value: '19110101' }], relations: [relation({ checked: false })], persons: [listed({ checked: false })],
    });
    expect(result).toMatchObject({ saved: 0, failures: [] });
    expect(order).toEqual([]);
  });

  it('adds an address without displacing the main one', async () => {
    const email = { channel: 'email' as const, value: 'neu@anna.example', streetName: '', streetNumber: '', zipCode: '', city: '', countryCode: '' };
    db['addresses'].push(Object.assign(new AddressModel(TENANT), { okey: 'e', addressChannel: 'email', email: 'alt@anna.example', isFavorite: true, parentKey: 'person.anna' }));
    await save(ofPerson, { fields: [{ id: 'f', checked: true, kind: 'address', address: email }] });
    expect(addresses.create.mock.calls[0][0]).toMatchObject({ email: 'neu@anna.example', isFavorite: false, parentKey: 'person.anna' });
  });

  it('writes the summary as its own notes block and nothing else', async () => {
    (db['persons'][0] as PersonModel).notes = 'Eigene Notiz';
    await save(ofPerson, { fields: [{ id: 'f', checked: true, kind: 'summary', value: 'Trainerin.' }] });
    const [collection, key, fields] = firestore.updateFields.mock.calls[0] as unknown as [string, string, { notes: string }];
    expect([collection, key, Object.keys(fields)]).toEqual(['persons', 'anna', ['notes']]);
    expect(fields.notes).toContain('Eigene Notiz');
    expect(fields.notes).toContain('Quelle: https://anna.example');
    expect(fields.notes).toContain('Trainerin.');
  });

  it('stores no portrait when one was added meanwhile or the person objects', async () => {
    const image = { fields: [{ id: 'f', checked: true, kind: 'image' as const, imageUrls: ['https://anna.example/a.jpg'] }] };
    const loadImage = vi.fn(async () => new File(['x'], 'a', { type: 'image/png' }));
    avatar.read.mockReturnValueOnce(of({ storagePath: 'x.jpg' }));
    await save(ofPerson, image, loadImage);
    (db['persons'][0] as PersonModel).usageImages = PrivacyUsage.Protected;
    await save(ofPerson, image, loadImage);
    expect(upload.uploadFile).not.toHaveBeenCalled();

    (db['persons'][0] as PersonModel).usageImages = PrivacyUsage.Public;
    expect(await save(ofPerson, image, loadImage)).toMatchObject({ saved: 1, failures: [] });
    expect(avatar.selectAvatar).toHaveBeenCalledWith('person.anna', expect.stringMatching(/\.png$/));
  });
});
