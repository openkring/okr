import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import Handlebars from 'handlebars';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { contractBaseOf, type ContractPeople, type ContractStandardFields, type GenerateContractResponse } from '@okr/business-contract-util';
import { previewPayload } from '@okr/content-pdf-template-util';
import { AVATAR_INFO_SHAPE, AvatarInfo, CategoryListModel, Field, TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import { renderDocument, type RenderSink } from '../pdf/render-document';
import { FakeDocRef, FakeFieldValue, FakeFirestore, FakeTransaction } from '../security/testing/firestore-fake';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import type { PostalAddress } from './contract-request.util';
import { firestoreGenerateDeps, generateContractDocument, GenerateDeps, prepareContractDocument } from './generate-contract';
import { syncContractSigning } from './contract-signing';
import { onContractWritten, registerContractDocument } from './index';

// ── Firestore and the private bucket in memory ──
const state = vi.hoisted(() => ({
  db: undefined as unknown, files: new Map<string, string>(), renderings: 0,
  onRender: undefined as (() => unknown) | undefined,
  onMetadata: undefined as (() => unknown) | undefined,
}));
vi.mock('firebase-admin/firestore', async (original) =>
  ({ ...(await original<typeof import('firebase-admin/firestore')>()), getFirestore: () => state.db,
    FieldValue: (await import('../security/testing/firestore-fake')).FakeFieldValue }));
vi.mock('../security/denials', () => ({ recordDenial: async () => undefined }));
vi.mock('../_storage/private-bucket', () => ({
  privateBucket: () => ({
    upload: async (content: string, { destination }: { destination: string }) => { state.files.set(destination, content); },
    file: (path: string) => ({
      exists: async () => [state.files.has(path)],
      download: async () => [Buffer.from(state.files.get(path) ?? '')],
      delete: async () => { state.files.delete(path); },
      getMetadata: async () => {
        await state.onMetadata?.();
        return [{ contentType: 'application/pdf', size: state.files.get(path)?.length }];
      },
      createReadStream: () => Readable.from([Buffer.from(state.files.get(path) ?? '')]),
      getSignedUrl: async (options: object) => [JSON.stringify({ path, ...options })],
    }),
  }),
}));
vi.mock('../pdf/render-document', () => ({
  renderDocument: vi.fn(async (_req: unknown, _uid: string, _tenantId: string, sink: RenderSink) => {
    // as with real files, no two renderings are equal
    const content = 'x'.repeat(10 + ++state.renderings);
    await sink.bucket.upload(content, { destination: sink.path });
    await state.onRender?.();
    return { sizeBytes: content.length };
  }),
}));

/** As in Firestore, a transaction reads first and writes afterwards. */
class Store extends FakeFirestore {
  public override runTransaction<T>(fn: (tx: FakeTransaction) => Promise<T>): Promise<T> {
    return super.runTransaction((tx) => {
      const read = tx.get.bind(tx);
      const get = (target: FakeDocRef) => {
        if (tx.writes.length > 0) throw new Error('a transaction reads before it writes');
        return read(target);
      };
      return fn(Object.assign(tx, { get, getAll: (...refs: FakeDocRef[]) => Promise.all(refs.map(get)) }) as FakeTransaction);
    });
  }
  public count(collection: string): number { return this.ids(collection).length; }
}
let store = new Store();
function seed(docs: Record<string, Record<string, unknown>>): void {
  store = new Store();
  state.db = store;
  Object.entries(docs).forEach(([path, data]) => store.seed(path, data));
}

const avatar = (key: string, modelType: AvatarInfo['modelType'], name1: string, name2: string): AvatarInfo =>
  ({ ...AVATAR_INFO_SHAPE, key, modelType, name1, name2 });
const RECORDS: Record<string, AvatarInfo> = {
  'org.muster': avatar('muster', 'org', '', 'Muster AG'),
  'org.beispiel': avatar('beispiel', 'org', '', 'Beispiel GmbH'),
  'person.anna': avatar('anna', 'person', 'Anna', 'Muster'),
  'person.bruno': avatar('bruno', 'person', 'Bruno', 'Beispiel'),
  'resource.boot': avatar('boot', 'resource', '', 'Boot 1'),
};
/** What the browser sends: the keys are right, everything else is made up. */
const sent = (key: string, modelType: AvatarInfo['modelType']): AvatarInfo =>
  ({ key, modelType, name1: 'sent', name2: 'sent', label: 'sent', type: 'sent', subType: 'sent' });
const HONORAR = { id: '1', key: 'honorar', label: 'Honorar', type: 'number', required: true } as Field;
const field = (type: string, key: string, over: object = {}): Field => ({ id: key, key, label: key, type, required: false, ...over }) as Field;
const ART = Object.assign(new CategoryListModel('bkg'), {
  name: 'art', i18n: '@business/contract/feature', translateItems: true, items: [{ name: 'a', icon: '' }, { name: 'b', icon: '' }, { name: 'c', icon: '' }],
});

interface Over {
  templateTenants?: string[]; template?: Partial<TemplateModel>; version?: Partial<TemplateVersionModel>; versionStatus?: 'draft' | 'published';
  templateVersion?: number; currentVersion?: number; recipientKey?: string; people?: Partial<ContractPeople>; standard?: Partial<ContractStandardFields>;
  fields?: Field[]; html?: string; answers?: unknown; emails?: Record<string, string>; postal?: PostalAddress;
  patterns?: 'none' | 'available' | 'required'; category?: CategoryListModel; deps?: Partial<GenerateDeps>;
}

function setup(over: Over) {
  const emails = over.emails ?? { anna: 'anna@example.com', bruno: 'bruno@example.com' };
  const deps = {
    readTemplate: vi.fn(async () => Object.assign(new TemplateModel('bkg'), {
      okey: 't1', tenants: over.templateTenants ?? ['bkg'], category: 'contract', status: 'published', currentVersion: over.currentVersion ?? 1, ...over.template,
    })),
    readVersion: vi.fn(async (_key: string, version: number) => Object.assign(new TemplateVersionModel(), {
      version, status: over.versionStatus ?? 'published', html: over.html ?? '<p>{{honorar}}</p>', fields: [HONORAR, ...(over.fields ?? [])], ...over.version,
    })),
    readParty: vi.fn(async (modelType: string, key: string) => RECORDS[`${modelType}.${key}`]),
    readPostal: vi.fn(async (parentKey: string) => {
      const postal: PostalAddress | undefined = parentKey === 'org.muster' && 'postal' in over ? over.postal
        : { street: 'Seestrasse 1', zipCity: '8712 Stäfa', countryCode: 'CH' };
      return postal;
    }),
    readEmail: vi.fn(async (key: string) => emails[key] ?? ''),
    readCategory: vi.fn(async (name: string) => 'category' in over ? over.category : name === 'art' ? ART : undefined),
    translate: vi.fn(async (key: string) => key.endsWith('.art.c.label') ? '' : `Label ${key.split('.')[2]}`),
    ...over.deps,
  };
  const run = () => prepareContractDocument({
    templateKey: 't1', templateVersion: over.templateVersion ?? 1,
    standard: { name: 'Mandat', contractType: 'mandate', contractNumber: '2027-1', startDate: '20270201', endDate: '', confidentiality: 'internal', ...over.standard },
    people: {
      recipient: sent(over.recipientKey ?? 'muster', 'org'), contact: sent('anna', 'person'), sender: sent('beispiel', 'org'),
      signers: [{ side: 'theirs', person: sent('anna', 'person') }, { side: 'ours', person: sent('bruno', 'person') }],
      ...over.people,
    },
    answers: (over.answers ?? { honorar: 1000 }) as Record<string, unknown>,
  }, 'bkg', { patterns: over.patterns ?? 'none', documentVersion: '1', today: '20270105' }, deps);
  return { deps, run };
}
async function prepare(over: Over) {
  const { payload, ...rest } = await setup(over).run();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { ...rest, payload: payload as Record<string, any> };
}
const answersOf = (fields: Field[], answers: Record<string, unknown>, over: Over = {}) => prepare({ fields, answers: { honorar: 1, ...answers }, ...over });
const refusesKeys = (fields: Field[], answers: Record<string, unknown>, keys: string[], over: Over = {}) =>
  expect(answersOf(fields, answers, over)).rejects.toMatchObject({ details: { reason: 'invalid-answers', keys } });

describe('prepareContractDocument: template', () => {
  it('refuses a template that is not available', async () => {
    await expect(prepare({ templateTenants: ['other'] })).rejects.toMatchObject({ details: { reason: 'template-not-available' } });
    await expect(prepare({ versionStatus: 'draft' })).rejects.toMatchObject({ details: { reason: 'template-not-available' } });
  });
  it.each<[string, Over]>([
    ['another category', { template: { category: 'invoice' } }],
    ['an email layout', { template: { kind: 'emailLayout' } }],
    ['an archived one', { template: { isArchived: true } }],
    ['a withdrawn one', { template: { status: 'archived' } }],
    ['one without fields', { version: { fields: [] } }],
    ['a version that is no number', { templateVersion: 1.5 }],
    ['a missing template', { deps: { readTemplate: async () => undefined } }],
    ['a missing version', { deps: { readVersion: async () => undefined } }],
  ])('refuses %s', async (_what, over) => {
    await expect(prepare(over)).rejects.toMatchObject({ details: { reason: 'template-not-available' } });
  });
  it('accepts a shared template', async () => {
    expect((await prepare({ templateTenants: ['system'] })).generated.templateKey).toBe('t1');
  });
  it('uses the version of the browser when a newer one was published', async () => {
    expect((await prepare({ templateVersion: 2, currentVersion: 3 })).generated.templateVersion).toBe(2);
  });
  it('refuses a text that does not match its fields, but not a field that is unused', async () => {
    await expect(prepare({ html: '{{unbekannt}}' })).rejects.toMatchObject({ details: { reason: 'template-mismatch' } });
    await expect(prepare({ html: '{{{honorar}}}' })).rejects.toMatchObject({ details: { reason: 'template-mismatch' } });
    expect((await prepare({ html: '<p></p>' })).payload['honorar']).toBe(1000);
  });
});

describe('prepareContractDocument: people and standard fields', () => {
  it('refuses a record of another tenant', async () => {
    await expect(prepare({ recipientKey: 'foreign' })).rejects.toMatchObject({ details: { reason: 'foreign-key' } });
  });
  it('never asks for a key that cannot be a record', async () => {
    const { run, deps } = setup({ recipientKey: 'a/b' });
    await expect(run()).rejects.toMatchObject({ details: { reason: 'foreign-key' } });
    expect(deps.readParty).not.toHaveBeenCalledWith('org', 'a/b', 'bkg');
  });
  it('prints and stores a person as sender, with their address', async () => {
    const { payload, generated } = await prepare({ people: { sender: sent('bruno', 'person') } });
    expect(payload['sender']).toEqual({ name: 'Bruno Beispiel', street: 'Seestrasse 1', zipCity: '8712 Stäfa', country: '' });
    expect(generated.sender).toEqual(RECORDS['person.bruno']);
  });
  it('names the places without the right people', async () => {
    await expect(prepare({ people: { contact: undefined } })).rejects.toMatchObject({ details: { reason: 'invalid-people', keys: ['contact'] } });
  });
  it('names the places whose record has no name', async () => {
    const without = (...keys: string[]) => prepare({ deps: {
      readParty: async (modelType, key) => keys.includes(key) ? avatar(key, modelType, ' ', '') : RECORDS[`${modelType}.${key}`],
    } });
    await expect(without('muster')).rejects.toMatchObject({ code: 'invalid-argument', details: { reason: 'invalid-people', keys: ['recipient'] } });
    await expect(without('beispiel', 'bruno')).rejects.toMatchObject({ details: { reason: 'invalid-people', keys: ['sender', 'signersOurs'] } });
    await expect(without('anna')).rejects.toMatchObject({ details: { reason: 'invalid-people', keys: ['contact', 'signersTheirs'] } });
  });
  it('names the standard fields that are not valid', async () => {
    await expect(prepare({ standard: { endDate: '20260101' } }))
      .rejects.toMatchObject({ details: { reason: 'invalid-answers', keys: ['contract.endDate'] } });
  });
  it('takes all names from the database', async () => {
    const { payload, generated } = await prepare({ patterns: 'required' });
    expect(JSON.stringify({ payload, generated })).not.toContain('sent');
    expect(generated).toEqual({
      templateKey: 't1', templateVersion: 1, answers: { honorar: 1000 },
      recipient: RECORDS['org.muster'], contact: RECORDS['person.anna'], sender: RECORDS['org.beispiel'],
      signers: [{ side: 'theirs', person: RECORDS['person.anna'] }, { side: 'ours', person: RECORDS['person.bruno'] }],
    });
  });
  it('prints the standard values, in the shape of the preview', async () => {
    const { payload } = await prepare({});
    expect(payload).toMatchObject({
      recipient: { name: 'Muster AG', street: 'Seestrasse 1', zipCity: '8712 Stäfa', country: '', isOrg: true },
      contact: { name: 'Anna Muster', firstName: 'Anna', lastName: 'Muster' },
      sender: { name: 'Beispiel GmbH', street: 'Seestrasse 1', zipCity: '8712 Stäfa', country: '' },
      contract: { name: 'Mandat', number: '2027-1', startDate: '01.02.2027', endDate: '' },
      document: { date: '05.01.2027', version: '1' },
    });
    const shape = (value: Record<string, unknown>) => Object.entries(value).map(([name, part]) =>
      [name, Object.keys(Array.isArray(part) ? part[0] : part ?? {}).sort()]).sort();
    const example = previewPayload([HONORAR], '{}', 'de');
    expect(shape({ ...payload, honorar: {} })).toEqual(shape({ ...example, honorar: {} }));
  });
  it('has no contact for a person, so that a condition on it is not met', async () => {
    const { payload, generated } = await prepare({ people: { recipient: sent('anna', 'person'), contact: undefined } });
    expect(payload['recipient']).toMatchObject({ name: 'Anna Muster', isOrg: false });
    expect(Handlebars.compile('{{#if contact}}z.H.{{/if}}{{contact.name}}')(payload)).toBe('');
    expect(Object.keys(generated)).not.toContain('contact');
  });
  it('prints a foreign country in the language of the template', async () => {
    const postal = { street: 'Rue 1', zipCity: '75001 Paris', countryCode: 'de' };
    expect((await prepare({ postal })).payload['recipient'].country).toBe('Deutschland');
    expect((await prepare({ postal, template: { language: 'fr' } })).payload['recipient'].country).toBe('Allemagne');
  });
  it('names a party without an address', async () => {
    const { missingAddress, payload } = await prepare({ postal: undefined });
    expect(missingAddress).toEqual(['Muster AG']);
    expect(payload['recipient']).toMatchObject({ name: 'Muster AG', street: '', zipCity: '', country: '' });
  });
  it('reads every record once', async () => {
    const { run, deps } = setup({
      patterns: 'available', fields: [field('person', 'a'), field('person', 'b')],
      answers: { honorar: 1, a: 'x', aKey: 'anna', b: 'x', bKey: 'anna' },
    });
    await run();
    const keys = deps.readParty.mock.calls.map(([type, key]) => `${type}.${key}`);
    expect(keys.sort()).toEqual(['org.beispiel', 'org.muster', 'person.anna', 'person.bruno']);
    expect(deps.readEmail).toHaveBeenCalledTimes(2);
  });
});

describe('prepareContractDocument: signature patterns', () => {
  it('prints none and reads no email', async () => {
    const { run, deps } = setup({ patterns: 'none' });
    expect((await run()).payload['signatures']).toEqual([
      { name: 'Anna Muster', side: 'theirs', pattern: '' }, { name: 'Bruno Beispiel', side: 'ours', pattern: '' }]);
    expect(deps.readEmail).not.toHaveBeenCalled();
  });
  it('prints them, and never stores an email', async () => {
    const { payload, generated, missingEmail } = await prepare({ patterns: 'required' });
    expect(payload['signatures'][0].pattern).toBe('#deepsign#anna@example.com#');
    expect(missingEmail).toEqual([]);
    expect(JSON.stringify(generated)).not.toContain('anna@example.com');
    expect(JSON.stringify((await prepare({})).generated)).not.toContain('anna@example.com');
  });
  it('refuses or lists who has no email', async () => {
    await expect(prepare({ emails: {}, patterns: 'required' })).rejects.toMatchObject({ details: { reason: 'missing-email', names: ['Anna Muster', 'Bruno Beispiel'] } });
    expect((await prepare({ emails: {}, patterns: 'available' })).missingEmail).toEqual(['Anna Muster', 'Bruno Beispiel']);
  });
  it.each(['a#1#@example.com', 'a@example.com#2', 'a b@example.com', 'a@example.com\n', 'a@b@example.com', 'anna', '<b>@example.com', `${'a'.repeat(250)}@example.com`])(
    'takes %j as no email', async (email) => {
      const { payload, missingEmail } = await prepare({ emails: { anna: email, bruno: 'bruno@example.com' }, patterns: 'available' });
      expect(missingEmail).toEqual(['Anna Muster']);
      expect(payload['signatures'][0].pattern).toBe('');
    });
});

describe('prepareContractDocument: answers', () => {
  it('names the missing ones and drops unknown keys', async () => {
    await expect(prepare({ answers: {} })).rejects.toMatchObject({ details: { reason: 'invalid-answers', keys: ['honorar'] } });
    await expect(prepare({ answers: [] })).rejects.toMatchObject({ details: { reason: 'invalid-answers', keys: ['honorar'] } });
    const { payload, generated } = await answersOf([], { fremd: 'x', recipient: { name: 'x' } });
    expect(generated.answers).toEqual({ honorar: 1 });
    expect(payload).not.toHaveProperty('fremd');
    expect(payload['recipient'].name).toBe('Muster AG');
  });
  it('escapes an answer and never reads it as a template', async () => {
    const { payload } = await answersOf([field('text', 'firma')], { firma: 'Müller & Söhne <b>{{x}}</b>' }, { html: '<p>{{firma}}</p>' });
    expect(Handlebars.compile('<p>{{firma}}</p>')(payload)).toBe('<p>Müller &amp; Söhne &lt;b&gt;{{x}}&lt;/b&gt;</p>');
  });
  it('prints dates, countries and labels, and stores what was entered', async () => {
    const fields = [field('date', 'ab'), field('country', 'land'), field('category', 'art', { categoryName: 'art', display: 'checkboxes' })];
    const answers = { ab: '20271231', land: 'DE', art: ['a', 'c'] };
    const { payload, generated } = await answersOf(fields, answers);
    expect(payload).toMatchObject({ ab: '31.12.2027', land: 'Deutschland', art: 'Label a, c' });
    expect(generated.answers).toEqual({ honorar: 1, ...answers });
  });
  it('refuses a category value that is not in the list', async () => {
    const single = field('category', 'art', { categoryName: 'art' });
    const many = field('category', 'art', { categoryName: 'art', display: 'checkboxes' });
    await refusesKeys([single], { art: 'x' }, ['art']);
    await refusesKeys([single], { art: 'other' }, ['art']);
    await refusesKeys([single], { art: 'a' }, ['art'], { category: undefined });
    await refusesKeys([many], { art: [''] }, ['art']);
    await refusesKeys([many], { art: ['a', 'x'] }, ['art']);
    await refusesKeys([many], { art: ['a', 'a'] }, ['art']);
  });
  it('accepts a text of one\'s own where the field allows it', async () => {
    const own = field('category', 'art', { categoryName: 'art', allowOther: true });
    expect((await answersOf([own], { art: 'other', artOther: 'Eigenes' })).payload['art']).toBe('Eigenes');
    await refusesKeys([own], { art: 'other' }, ['artOther']);
  });
  it('refuses it where another field has the key of that text', async () => {
    const own = field('category', 'art', { categoryName: 'art', allowOther: true });
    await refusesKeys([own, field('text', 'artOther')], { art: 'other', artOther: 'Eigenes' }, ['art']);
    // a label has no answer, so its key is free
    expect((await answersOf([own, field('label', 'artOther')], { art: 'other', artOther: 'Eigenes' })).payload['art']).toBe('Eigenes');
  });
  it('takes the name of a picked record from the database', async () => {
    const { payload, generated } = await answersOf([field('resource', 'boot'), field('org', 'firma')], { boot: 'gefälscht', bootKey: 'boot', firma: '' });
    expect(payload).toMatchObject({ boot: 'Boot 1', firma: '' });
    expect(generated.answers).toEqual({ honorar: 1, boot: 'Boot 1', bootKey: 'boot' });
  });
  it('refuses a picked record that is not known, also where a form would take any text', async () => {
    const person = field('person', 'zeuge', { allowCustom: true });
    await refusesKeys([person], { zeuge: 'Anna', zeugeKey: 'foreign' }, ['zeuge']);
    await refusesKeys([person], { zeuge: 'Anna' }, ['zeuge']);
    await refusesKeys([person], { zeuge: 'Muster', zeugeKey: 'muster' }, ['zeuge']);
    await refusesKeys([person], { zeuge: 'Anna', zeugeKey: 'x'.repeat(101) }, ['zeuge']);
    await refusesKeys([person], { zeuge: 'Anna', zeugeKey: '../anna' }, ['zeuge']);
  });
  it('checks a condition against the name in the database', async () => {
    const extra = field('text', 'grund', { required: true, visibleIf: { match: 'all', conditions: [{ fieldId: 'zeuge', op: 'equals', value: 'Anna Muster' }] } });
    await refusesKeys([field('person', 'zeuge'), extra], { zeuge: 'jemand', zeugeKey: 'anna' }, ['grund']);
  });
  it('refuses a text that is too long', async () => {
    await refusesKeys([field('text', 'firma')], { firma: 'x'.repeat(5001) }, ['firma']);
    await refusesKeys([field('iban', 'konto')], { konto: `CH9300762011623852957${' '.repeat(500)}` }, ['konto']);
    expect((await answersOf([field('text', 'firma')], { firma: 'x'.repeat(5000) })).payload['firma']).toHaveLength(5000);
  });
  it('never repeats an answer in the error', async () => {
    const error = await answersOf([field('text', 'firma', { maxLength: 3 })], { firma: 'geheim' }).catch((e: unknown) => e);
    expect(JSON.stringify(error) + String(error)).not.toContain('geheim');
  });
});

describe('firestoreGenerateDeps', () => {
  const deps = firestoreGenerateDeps();
  beforeEach(() => seed({}));

  it('reads the records of the tenant only', async () => {
    seed({
      'persons/anna': { tenants: ['bkg'], firstName: 'Anna', lastName: 'Muster' },
      'orgs/muster': { tenants: ['bkg'], name: 'Muster AG', type: 'legalEntity' },
      'resources/boot': { tenants: ['other'], name: 'Boot' },
    });
    expect(await deps.readParty('person', 'anna', 'bkg')).toEqual({ ...RECORDS['person.anna'], label: 'Anna Muster' });
    expect(await deps.readParty('org', 'muster', 'bkg')).toEqual({ ...RECORDS['org.muster'], type: 'legalEntity', label: 'Muster AG' });
    expect(await deps.readParty('resource', 'boot', 'bkg')).toBeUndefined();
    expect(await deps.readParty('person', 'muster', 'bkg')).toBeUndefined();
  });
  it('reads a template and its version', async () => {
    seed({ 'templates/t1': { name: 'Mandat' }, 'templates/t1/versions/2': { html: 'x' } });
    expect(await deps.readTemplate('t1')).toMatchObject({ okey: 't1', name: 'Mandat' });
    expect(await deps.readVersion('t1', 2)).toMatchObject({ html: 'x' });
    expect(await deps.readTemplate('t2')).toBeUndefined();
    expect(await deps.readVersion('t1', 3)).toBeUndefined();
  });
  it('reads addresses of persons and organisations', async () => {
    const postal = { addressChannel: 'postal', isArchived: false, isFavorite: true, streetName: 'Seestrasse', streetNumber: '1', zipCode: '8712', city: 'Stäfa', countryCode: 'DE' };
    seed({
      'addresses/1': { ...postal, parentKey: 'org.muster', tenants: ['bkg'] },
      'addresses/2': { ...postal, parentKey: 'person.anna', tenants: ['other'] },
      'addresses/3': { addressChannel: 'email', isArchived: false, email: 'anna@example.com', parentKey: 'person.anna', tenants: ['bkg'] },
    });
    expect(await deps.readPostal('org.muster', 'bkg')).toEqual({ street: 'Seestrasse 1', zipCity: '8712 Stäfa', countryCode: 'DE' });
    expect(await deps.readPostal('person.anna', 'bkg')).toBeUndefined();
    // a contract request prints the address without its country, as before
    expect(await createFirestoreDeps().postalAddressFor('anna', 'other')).toEqual({ street: 'Seestrasse 1', zipCity: '8712 Stäfa' });
    expect(await createFirestoreDeps().postalAddressFor('anna', 'bkg')).toBeUndefined();
    expect(await deps.readEmail('anna', 'bkg')).toBe('anna@example.com');
    expect(await deps.readEmail('bruno', 'bkg')).toBe('');
  });
  it('prefers the list of the tenant to the shared one', async () => {
    seed({
      'categories/1': { name: 'art', tenants: ['system'], items: [] },
      'categories/2': { name: 'art', tenants: ['other'], items: [] },
    });
    expect(await deps.readCategory('art', 'bkg')).toMatchObject({ tenants: ['system'] });
    store.seed('categories/3', { name: 'art', tenants: ['bkg'], items: [] });
    expect(await deps.readCategory('art', 'bkg')).toMatchObject({ tenants: ['bkg'] });
    store.tamper('categories/3', { isArchived: true });
    expect(await deps.readCategory('art', 'bkg')).toMatchObject({ tenants: ['system'] });
  });
  it('translates a label, in German when the language has none', async () => {
    seed({ 'i18nDefault/1': { module: 'business/contract/feature', key: 'art.a.label', de: 'Erste', fr: 'Première', it: '' } });
    const key = '@business/contract/feature.art.a.label';
    expect(await deps.translate(key, 'bkg', 'fr')).toBe('Première');
    expect(await deps.translate(key, 'bkg', 'it')).toBe('Erste');
    expect(await deps.translate(`${key}x`, 'bkg', 'de')).toBe('');
  });
});

// ──────────────────────────────────────────
// The callable
// ──────────────────────────────────────────

const RUNNING = { esignId: 'e1', state: 'running', startedAt: '20270101120000', startedBy: 'u1' };
const PEOPLE: ContractPeople = {
  recipient: sent('muster', 'org'), contact: sent('anna', 'person'), sender: sent('beispiel', 'org'),
  signers: [{ side: 'theirs', person: sent('anna', 'person') }, { side: 'ours', person: sent('bruno', 'person') }],
};
const STANDARD: ContractStandardFields = {
  name: 'Mandat', contractType: 'mandate', contractNumber: '2027-1', startDate: '20270201', endDate: '', confidentiality: 'internal',
};

interface Call { uid?: string; roles?: Record<string, boolean>; callerTenant?: string; [field: string]: unknown }

/** Calls as a treasurer of bkg, unless told otherwise. The pause between two calls is over, unless `isTooSoon`. */
async function call({ uid = 'u1', roles = { treasurer: true }, callerTenant = 'bkg', isTooSoon, ...data }: Call): Promise<GenerateContractResponse> {
  store.seed(`users/${uid}`, { tenants: [callerTenant], roles, personKey: 'bruno' });
  // as the wizard does it; a test can start with something else
  const base = typeof data['baseDocKey'] === 'string' && !('base' in data) ? { base: contractBaseOf(store.dump('contracts/c1') ?? {}) } : {};
  if (!isTooSoon) for (const id of store.ids('_rateLimits')) store.remove(`_rateLimits/${id}`);
  return await generateContractDocument.run({
    auth: { uid, token: {} }, app: { appId: 'app' }, rawRequest: { headers: {} },
    data: { templateKey: 't1', templateVersion: 1, standard: STANDARD, people: PEOPLE, answers: { honorar: 1000 }, purpose: 'save', contractKey: 'c1', ...base, ...data },
  } as never) as GenerateContractResponse;
}
const save = (over: Call = {}) => call({ docKey: 'n1', ...over });
/** A contract with one generated file `n1`, to which `n2` is added. */
async function saveVersion({ head, headState, contract, ...over }: Call & { head?: object; headState?: string; contract?: object } = {}) {
  await save();
  if (head) store.tamper('contract-documents/n1', head as Record<string, unknown>);
  if (contract) store.tamper('contracts/c1', contract as Record<string, unknown>);
  if (headState) store.tamper('contracts/c1', { documents: [{ docKey: 'n1', role: 'contract', title: 'Mandat', docState: headState }] });
  return save({ docKey: 'n2', baseDocKey: 'n1', ...over });
}
const contract = () => store.dump('contracts/c1') as Record<string, unknown> & { documents: Record<string, unknown>[]; parties: { role: string; avatar: AvatarInfo }[] };
const file = (key: string) => store.dump(`contract-documents/${key}`) as Record<string, unknown>;
/** Every record has its own file, whose size and hash it names, and no other file is there. */
function expectFilesToMatch(...docKeys: string[]) {
  expect(store.ids('contract-documents')).toEqual(docKeys);
  const paths = docKeys.map((key) => {
    const { fullPath, size, hash } = file(key) as { fullPath: string; size: number; hash: string };
    expect(fullPath).toMatch(new RegExp(`^tenant/bkg/contracts/c1/${key}-[0-9a-f-]{36}\\.pdf$`));
    const content = state.files.get(fullPath) ?? '';
    expect({ size, hash }).toEqual({ size: content.length, hash: createHash('sha256').update(content).digest('hex') });
    return fullPath;
  });
  expect([...state.files.keys()].sort()).toEqual(paths.sort());
}
const rendered = () => vi.mocked(renderDocument).mock.calls.at(-1)?.[0];

describe('generateContractDocument', () => {
  beforeEach(() => {
    state.files.clear();
    state.onRender = undefined;
    vi.mocked(renderDocument).mockClear();
    const person = (firstName: string, lastName: string, tenants = ['bkg']) => ({ tenants, firstName, lastName });
    seed({
      'templates/t1': { tenants: ['bkg'], name: 'Mandat', category: 'contract', status: 'published', currentVersion: 1 },
      'templates/t1/versions/1': { version: 1, status: 'published', html: '<p>{{honorar}}</p>', fields: [HONORAR] },
      'orgs/muster': { tenants: ['bkg'], name: 'Muster AG' },
      'orgs/beispiel': { tenants: ['bkg'], name: 'Beispiel GmbH' },
      'persons/anna': person('Anna', 'Muster'),
      'persons/bruno': person('Bruno', 'Beispiel'),
    });
  });

  describe('access', () => {
    it('lets a treasurer or an admin of the tenant in only, also for a preview', async () => {
      for (const purpose of [{ purpose: 'save', docKey: 'n1' }, { purpose: 'preview', format: 'pdf' }]) {
        await expect(call({ ...purpose, roles: { privileged: true } })).rejects.toMatchObject({ code: 'permission-denied' });
        await expect(call({ ...purpose, callerTenant: 'other' })).rejects.toMatchObject({ details: { reason: 'template-not-available' } });
      }
      expect(renderDocument).not.toHaveBeenCalled();
      await expect(save({ roles: { admin: true } })).resolves.toMatchObject({ docKey: 'n1' });
    });
    it('does not tell a contract of another tenant from a missing one', async () => {
      await save();
      const before = contract();
      const foreign = { callerTenant: 'other' };
      const refusals = [
        call({ ...foreign, docKey: 'n2', baseDocKey: 'n1' }), call({ ...foreign, docKey: 'n2' }), call({ ...foreign, docKey: 'n1' }),
        call({ ...foreign, purpose: 'preview', format: 'pdf', baseDocKey: 'n1' }), call({ purpose: 'preview', format: 'pdf', baseDocKey: 'gone' }),
        call({ contractKey: 'gone', docKey: 'n2', baseDocKey: 'n1' }),
      ];
      const errors = await Promise.all(refusals.map((refused) => refused.catch((e: unknown) => e)));
      expect(new Set(errors.map((e) => `${(e as { code: string }).code} ${(e as Error).message}`)).size).toBe(1);
      expect(errors[0]).toMatchObject({ code: 'not-found' });
      expect(contract()).toEqual(before);
    });
    it('refuses a request that is not complete', async () => {
      for (const over of [{ purpose: 'x' }, { purpose: 'preview', format: 'html' }, { docKey: '../n1' }, { docKey: undefined }, { contractKey: 'a/b' }, { baseDocKey: 'a/b' },
        { purpose: 'preview', format: 'pdf', baseDocKey: 'a/b' }]) {
        await expect(save(over)).rejects.toMatchObject({ code: 'invalid-argument' });
      }
      expect(state.files.size).toBe(0);
    });
    it('waits between two calls, but not to answer a repeated one', async () => {
      const preview = { purpose: 'preview', format: 'pdf', isTooSoon: true };
      await save({ isTooSoon: true });
      await expect(save({ isTooSoon: true })).resolves.toMatchObject({ docKey: 'n1' });
      await expect(save({ isTooSoon: true, contractKey: 'c2', docKey: 'n2' })).rejects.toMatchObject({ code: 'resource-exhausted' });
      await call(preview);
      await expect(call(preview)).rejects.toMatchObject({ code: 'resource-exhausted' });
    });
  });

  describe('preview', () => {
    const preview = (over: Call = {}) => call({ purpose: 'preview', format: 'pdf', ...over });
    const written = () => ['contracts', 'contract-documents', 'docGenerations'].map((name) => store.count(name));

    it('returns a link for ten minutes and saves nothing', async () => {
      const { url, ...rest } = await preview();
      expect(rest).toEqual({ missingAddress: ['Muster AG', 'Beispiel GmbH'], missingEmail: [] });
      const link = JSON.parse(url ?? '');
      expect(link).toMatchObject({ path: 'tenant/bkg/contract-previews/u1.pdf', action: 'read', responseDisposition: 'inline; filename="contract.pdf"' });
      expect(Math.abs(link.expires - Date.now() - 600_000)).toBeLessThan(5000);
      expect([...state.files.keys()]).toEqual(['tenant/bkg/contract-previews/u1.pdf']);
      expect(written()).toEqual([0, 0, 0]);
    });
    it('renders the checked version of the template, with signature marks in Word only', async () => {
      store.seed('addresses/1', { addressChannel: 'email', isArchived: false, email: 'anna@example.com', parentKey: 'person.anna', tenants: ['bkg'] });
      await preview();
      expect(rendered()).toMatchObject({ templateId: 't1', templateVersion: 1, options: { outputFormat: 'pdf' }, payload: { honorar: 1000, document: { version: '1' } } });
      expect(JSON.stringify(rendered())).not.toContain('#deepsign#');
      const { url, missingEmail } = await preview({ format: 'docx' });
      expect(JSON.parse(url ?? '').path).toBe('tenant/bkg/contract-previews/u1.docx');
      expect(JSON.stringify(rendered())).toContain('#deepsign#anna@example.com#');
      expect(missingEmail).toEqual(['Bruno Beispiel']);
    });
    it('prints the number of the next version', async () => {
      await save();
      await preview({ baseDocKey: 'n1' });
      expect(rendered()?.payload?.['document']).toMatchObject({ version: '2' });
      expect(written()).toEqual([1, 1, 0]);
    });
    it('does not name the contract in the link', async () => {
      const { url } = await preview({ format: 'docx', standard: { ...STANDARD, name: 'Mandat – Müller' } });
      expect(JSON.parse(url ?? '').responseDisposition).toBe('inline; filename="contract.docx"');
    });
  });

  describe('save', () => {
    it('creates the contract with its file', async () => {
      expect(await save()).toEqual({ contractKey: 'c1', docKey: 'n1', missingAddress: ['Muster AG', 'Beispiel GmbH'], missingEmail: [] });
      expect(contract()).toMatchObject({
        ...STANDARD, tenants: ['bkg'], state: 'draft', partyPersonKeys: [], isStrictlyConfidential: false, isArchived: false,
        documents: [{ docKey: 'n1', role: 'contract', title: 'Mandat', docState: 'draft' }],
      });
      expect(contract()['index']).toContain('Muster AG');
      expect(contract()).not.toHaveProperty('okey');
      expect(file('n1')).toMatchObject({
        contractKey: 'c1', title: 'Mandat', mimeType: 'application/pdf', version: '1', priorVersionKey: '',
        authorKey: 'bruno', tenants: ['bkg'], partyPersonKeys: [], isStrictlyConfidential: false,
        generated: { templateKey: 't1', templateVersion: 1, answers: { honorar: 1000 } },
      });
      expectFilesToMatch('n1');
    });
    it('stores the contact person with the file, not as a party', async () => {
      await save();
      expect(file('n1')['generated']).toMatchObject({ contact: { key: 'anna', name1: 'Anna' } });
      expect(contract().parties.map(({ role, avatar }) => [role, avatar.key])).toEqual([['internal', 'beispiel'], ['counterparty', 'muster']]);
      expect(JSON.stringify(contract())).not.toContain('anna');
    });
    it('gives a person who is the recipient access to the contract and the file', async () => {
      await save({ people: { ...PEOPLE, recipient: sent('anna', 'person'), contact: undefined } });
      expect(contract()['partyPersonKeys']).toEqual(['anna']);
      expect(file('n1')['partyPersonKeys']).toEqual(['anna']);
    });
    it('takes only the standard fields from the request', async () => {
      await save({ standard: { ...STANDARD, tenants: ['other'], state: 'active' } });
      expect(contract()).toMatchObject({ tenants: ['bkg'], state: 'draft' });
    });
    it('saves a repeated request once', async () => {
      const first = await save();
      const { contractKey, docKey } = await save();
      expect({ contractKey, docKey }).toEqual({ contractKey: first.contractKey, docKey: first.docKey });
      expect(renderDocument).toHaveBeenCalledTimes(1);
      expect(store.count('contracts')).toBe(1);
      expect(store.count('contract-documents')).toBe(1);
    });
    it('keeps one record and its own file when two equal requests run at the same time', async () => {
      let waiting = 0;
      let release: () => void = () => undefined;
      const both = new Promise<void>((resolve) => { release = resolve; });
      state.onRender = async () => {
        if (++waiting === 2) { store.holdCommits(2); release(); }
        await both;
      };
      const results = await Promise.all([save(), save({ uid: 'u2' })]);
      expect(results.map((r) => r.docKey)).toEqual(['n1', 'n1']);
      expect(store.retries).toBe(1);
      expect(contract().documents).toHaveLength(1);
      expectFilesToMatch('n1');
    });
    it('keeps the file of the request that saved first', async () => {
      state.onRender = async () => {
        state.onRender = undefined;
        await save({ uid: 'u2' });
      };
      await expect(save()).resolves.toMatchObject({ docKey: 'n1' });
      expect(renderDocument).toHaveBeenCalledTimes(2);
      expectFilesToMatch('n1');
    });
    it('removes only its own file when it fails before an equal request has saved', async () => {
      const gate = () => {
        let open: () => void = () => undefined;
        return { passed: new Promise<void>((resolve) => { open = resolve; }), open: () => open() };
      };
      const [otherRendered, firstFailed] = [gate(), gate()];
      let other: Promise<unknown> | undefined;
      state.onRender = async () => {
        if (other) { otherRendered.open(); return firstFailed.passed; }
        other = Promise.resolve();
        other = save({ uid: 'u2' });
        await otherRendered.passed;
        const run = store.runTransaction.bind(store);
        store.runTransaction = async () => { store.runTransaction = run; throw new Error('unavailable'); };
      };
      await expect(save()).rejects.toThrow('unavailable');
      firstFailed.open();
      await expect(other).resolves.toMatchObject({ docKey: 'n1' });
      expectFilesToMatch('n1');
    });
    it('refuses the key of a file in another contract', async () => {
      await save();
      await expect(save({ contractKey: 'c2' })).rejects.toMatchObject({ code: 'not-found' });
      expect(store.count('contracts')).toBe(1);
      expect(state.files.size).toBe(1);
    });
    it('refuses a contract that exists when no version is named', async () => {
      await save();
      await expect(save({ docKey: 'n2' })).rejects.toMatchObject({ code: 'aborted', details: { reason: 'contract-changed' } });
      expect(renderDocument).toHaveBeenCalledTimes(1);
    });
    it('removes the file when the contract cannot be saved', async () => {
      state.onRender = () => store.seed('contracts/c1', { tenants: ['bkg'], name: 'schneller' });
      await expect(save()).rejects.toMatchObject({ details: { reason: 'contract-changed' } });
      expect(state.files.size).toBe(0);
      expect(contract()['name']).toBe('schneller');
      expect(store.count('contract-documents')).toBe(0);
    });
    it('leaves nothing behind when the rendering breaks off', async () => {
      state.onRender = () => { throw new Error('timeout'); };
      await expect(save()).rejects.toThrow('timeout');
      expect(state.files.size).toBe(0);
      expect(store.count('contracts') + store.count('contract-documents')).toBe(0);
    });
    it('keeps the file when it was saved but the answer got lost', async () => {
      state.onRender = () => {
        const run = store.runTransaction.bind(store);
        store.runTransaction = async (fn) => { await run(fn); throw new Error('unavailable'); };
      };
      await expect(save()).rejects.toThrow();
      expectFilesToMatch('n1');
    });
    it('keeps the file when the transaction runs again after it was saved', async () => {
      state.onRender = () => {
        const run = store.runTransaction.bind(store);
        store.runTransaction = async (fn) => { await run(fn); return run(fn); };
      };
      await expect(save()).resolves.toMatchObject({ docKey: 'n1' });
      expectFilesToMatch('n1');
    });
  });

  describe('new version', () => {
    const guarantor = { role: 'guarantor', avatar: RECORDS['person.bruno'] };

    it('takes the place of the previous file, which stays stored', async () => {
      expect(await saveVersion()).toMatchObject({ contractKey: 'c1', docKey: 'n2' });
      expect(contract().documents.map((d) => d['docKey'])).toEqual(['n2']);
      expect(file('n2')).toMatchObject({ version: '2', priorVersionKey: 'n1' });
      expect(rendered()?.payload?.['document']).toMatchObject({ version: '2' });
      expectFilesToMatch('n1', 'n2');
    });
    it('changes the standard fields and the recipient, and keeps everything else', async () => {
      await save();
      const kept = { state: 'negotiating', notes: 'Notiz', responsible: RECORDS['person.bruno'], tags: 'x', reminderLeadDays: [5], remindersSent: ['r'], value: { amount: 5 } };
      const annex = { docKey: 'annex', role: 'annex', title: 'Anhang', docState: 'final' };
      const patch = { ...kept, parties: [guarantor, ...contract().parties], documents: [annex, { ...contract().documents[0], sharedWithMembers: true }] };
      const standard = { ...STANDARD, name: 'Neu', endDate: '20280101', confidentiality: 'strictlyConfidential' };
      await saveVersion({ contract: patch, standard, people: { ...PEOPLE, recipient: sent('anna', 'person'), contact: undefined } });
      expect(contract()).toMatchObject({ ...kept, ...standard, isStrictlyConfidential: true, partyPersonKeys: ['bruno', 'anna'] });
      expect(contract().parties.map(({ role, avatar }) => [role, avatar.key])).toEqual([['guarantor', 'bruno'], ['internal', 'beispiel'], ['counterparty', 'anna']]);
      expect(contract().documents).toEqual([annex, { docKey: 'n2', role: 'contract', title: 'Neu', docState: 'draft', sharedWithMembers: true }]);
      expect(file('n2')).toMatchObject({ isStrictlyConfidential: true, partyPersonKeys: ['bruno', 'anna'] });
    });
    it('follows an uploaded version, also one without the newer fields', async () => {
      await save();
      store.seed('contract-documents/up', { contractKey: 'c1', priorVersionKey: 'n1', version: '2' });
      store.tamper('contracts/c1', { documents: [{ docKey: 'up', role: 'contract', title: 'Word', docState: 'redline' }] });
      await save({ docKey: 'n3', baseDocKey: 'up', people: { ...PEOPLE, recipient: sent('beispiel', 'org') } });
      expect(file('n3')).toMatchObject({ version: '3', priorVersionKey: 'up' });
      // the recipient is the one the last generated version had set
      expect(contract().parties.map((p) => p.avatar.key)).toEqual(['beispiel', 'beispiel']);
    });
    it('refuses any file but the newest one of the chain', async () => {
      const isChanged = { code: 'aborted', details: { reason: 'contract-changed' } };
      await expect(saveVersion({ baseDocKey: 'old' })).rejects.toMatchObject(isChanged);
      await save({ docKey: 'n2', baseDocKey: 'n1' });
      await expect(save({ docKey: 'n3', baseDocKey: 'n1' })).rejects.toMatchObject(isChanged);
      store.seed('contract-documents/annex', { contractKey: 'c1' });
      store.tamper('contracts/c1', { documents: [...contract().documents, { docKey: 'annex', role: 'annex', title: 'a', docState: 'final' }] });
      await expect(save({ docKey: 'n3', baseDocKey: 'annex' })).rejects.toMatchObject(isChanged);
      expect(state.files.size).toBe(2);
    });
    it('refuses a signed contract, and one that is being signed', async () => {
      await expect(saveVersion({ head: { signing: RUNNING } })).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'signing' } });
      await expect(save({ docKey: 'n2', baseDocKey: 'n1', isTooSoon: false })).rejects.toMatchObject({ details: { reason: 'signing' } });
      store.tamper('contract-documents/n1', { signing: { ...RUNNING, state: 'rejected' } });
      store.tamper('contracts/c1', { documents: [{ ...contract().documents[0], docState: 'signed' }] });
      await expect(save({ docKey: 'n2', baseDocKey: 'n1' })).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'signed' } });
      expect(renderDocument).toHaveBeenCalledTimes(1);
    });
    it.each<[string, () => void, object]>([
      ['a signature was started', () => store.tamper('contract-documents/n1', { signing: RUNNING }), { details: { reason: 'signing' } }],
      ['the contract moved to another tenant', () => store.tamper('contracts/c1', { tenants: ['other'] }), { code: 'not-found' }],
      ['the contract was deleted', () => store.remove('contracts/c1'), { code: 'not-found' }],
      ['another version was saved', () => store.tamper('contracts/c1', { documents: [{ docKey: 'x', role: 'contract', title: 'x', docState: 'draft' }] }), { details: { reason: 'contract-changed' } }],
    ])('decides again after rendering: %s', async (_what, change, refused) => {
      await save();
      state.onRender = change;
      await expect(save({ docKey: 'n2', baseDocKey: 'n1' })).rejects.toMatchObject(refused);
      expectFilesToMatch('n1');
    });

    describe('when the contract was changed meanwhile', () => {
      const isChanged = { code: 'aborted', details: { reason: 'contract-changed' } };
      const bruno = { role: 'counterparty', avatar: RECORDS['person.bruno'] };
      const next = (over: Call = {}) => save({ docKey: 'n2', baseDocKey: 'n1', ...over });

      it.each<[string, () => Record<string, unknown>]>([
        ['the end date', () => ({ endDate: '20271231' })],
        ['the confidentiality', () => ({ confidentiality: 'strictlyConfidential', isStrictlyConfidential: true })],
        ['a party', () => ({ parties: [contract().parties[0], bruno] })],
        ['one more party in the role of the recipient', () => ({ parties: [...contract().parties, bruno] })],
        ['the archive', () => ({ isArchived: true })],
      ])('refuses and changes nothing: %s', async (_what, change) => {
        await save();
        const base = contractBaseOf(contract() as never);
        const [original, patch] = [contract(), change()];
        store.tamper('contracts/c1', patch);
        await expect(next({ base })).rejects.toMatchObject(isChanged);
        expect(renderDocument).toHaveBeenCalledTimes(1);
        // also while the document is made
        store.seed('contracts/c1', original);
        state.onRender = () => store.tamper('contracts/c1', patch);
        await expect(next({ base })).rejects.toMatchObject(isChanged);
        expect(renderDocument).toHaveBeenCalledTimes(2);
        expect(contract()).toEqual({ ...original, ...patch });
        expectFilesToMatch('n1');
      });
      it('saves when nothing it writes was changed', async () => {
        await save();
        const base = contractBaseOf(contract() as never);
        const guarantor = { role: 'guarantor', avatar: RECORDS['person.bruno'] };
        store.tamper('contracts/c1', { notes: 'neu', state: 'active', parties: [guarantor, ...[...contract().parties].reverse()] });
        await expect(next({ base, standard: { ...STANDARD, endDate: '20280101' } })).resolves.toMatchObject({ docKey: 'n2' });
        expect(contract()).toMatchObject({ endDate: '20280101', notes: 'neu', state: 'active' });
      });
      it('takes an old contract without the fields', async () => {
        await save();
        const { contractNumber, endDate, confidentiality, ...old } = contract();
        void [contractNumber, endDate, confidentiality];
        store.seed('contracts/c1', old);
        const base = contractBaseOf({ ...old, contractNumber: '', endDate: '', confidentiality: 'internal' } as never);
        await expect(next({ base })).resolves.toMatchObject({ docKey: 'n2' });
      });
      it('answers a repeated request, also when the contract was changed or archived after it was saved', async () => {
        await save();
        const base = contractBaseOf(contract() as never);
        await next({ base, standard: { ...STANDARD, name: 'Neu' } });
        store.tamper('contracts/c1', { isArchived: true, endDate: '20271231' });
        await expect(next({ base, standard: { ...STANDARD, name: 'Neu' } })).resolves.toMatchObject({ docKey: 'n2' });
        expect(contract()['endDate']).toBe('20271231');
      });
      it('needs to know what the new version started with', async () => {
        await save();
        for (const base of [undefined, null, {}, { standard: STANDARD }, { standard: { ...STANDARD, name: 5 }, parties: [] }, { standard: STANDARD, parties: [{ role: 'x' }] }]) {
          await expect(next({ base })).rejects.toMatchObject({ code: 'invalid-argument' });
        }
        expect(store.count('contract-documents')).toBe(1);
        // a preview saves nothing
        await expect(call({ purpose: 'preview', format: 'pdf', baseDocKey: 'n1', base: undefined })).resolves.toHaveProperty('url');
      });
      it('does not bring back a recipient who was replaced by hand', async () => {
        await save();
        store.tamper('contracts/c1', { parties: [contract().parties[0], { role: 'counterparty', avatar: RECORDS['person.anna'] }], partyPersonKeys: ['anna'] });
        await next({ people: { ...PEOPLE, recipient: sent('anna', 'person'), contact: undefined } });
        expect(contract().parties.map(({ role, avatar }) => [role, avatar.key])).toEqual([['internal', 'beispiel'], ['counterparty', 'anna']]);
        expect(contract()['partyPersonKeys']).toEqual(['anna']);
      });
    });

    describe('with another type', () => {
      const loan = { principal: { amount: 100000 }, interestRate: 2, rateFixedUntil: '20270601' };
      const subscription = { plan: 'Pro' };
      const nextOfType = async (from: string, to: string) => {
        await saveVersion({ contract: { contractType: from, loan, subscription }, standard: { ...STANDARD, contractType: to } });
        return contract();
      };
      it('deletes the terms of the former type', async () => {
        const changed = await nextOfType('loan', 'mandate');
        expect(changed).not.toHaveProperty('loan');
        expect(changed).not.toHaveProperty('subscription');
      });
      it('keeps the terms that the type has', async () => {
        const changed = await nextOfType('loan', 'mortgage');
        expect(changed['loan']).toEqual(loan);
        expect(changed).not.toHaveProperty('subscription');
      });
      it('keeps those of a subscription', async () => {
        const changed = await nextOfType('subscription', 'subscription');
        expect(changed['subscription']).toEqual(subscription);
        expect(changed).not.toHaveProperty('loan');
      });
      it('makes no empty terms for a loan', async () => {
        await save({ standard: { ...STANDARD, contractType: 'loan' } });
        expect(contract()).not.toHaveProperty('loan');
        await save({ docKey: 'n2', baseDocKey: 'n1', standard: { ...STANDARD, contractType: 'mandate' } });
        await save({ docKey: 'n3', baseDocKey: 'n2', standard: { ...STANDARD, contractType: 'loan' } });
        expect(contract()).not.toHaveProperty('loan');
      });
    });
  });
});

describe('registerContractDocument', () => {
  const PATH = 'tenant/bkg/contracts/c1/n2.pdf';
  const START = {
    'users/u1': { tenants: ['bkg'], roles: { treasurer: true }, personKey: 'bruno' },
    'contracts/c1': { tenants: ['bkg'], documents: [{ docKey: 'n1', role: 'contract', title: 'Mandat', docState: 'final' }] },
    'contract-documents/n1': { contractKey: 'c1', version: '1', generated: { templateKey: 't1' } },
  };
  const register = (over: object = {}) => registerContractDocument.run({
    auth: { uid: 'u1', token: {} }, app: { appId: 'app' }, rawRequest: { headers: {} },
    data: { contractKey: 'c1', docKey: 'n2', fileName: 'a.pdf', role: 'contract', docState: 'redline', title: 'Word', priorVersionKey: 'n1', ...over },
  } as never);
  const everything = () => ['contracts', 'contract-documents'].flatMap((name) => store.ids(name).map((id) => [id, store.dump(`${name}/${id}`)]));

  beforeEach(() => {
    seed(START);
    state.files.clear();
    state.files.set(PATH, 'uploaded');
    state.onMetadata = undefined;
  });

  it('adds an uploaded version after a generated one', async () => {
    await expect(register()).resolves.toEqual({ ref: { docKey: 'n2', role: 'contract', title: 'Word', docState: 'redline' } });
    expect(contract().documents.map((d) => d['docKey'])).toEqual(['n2']);
    expect(file('n2')).toMatchObject({ version: '2', priorVersionKey: 'n1', fullPath: PATH, size: 8 });
  });
  it.each([['running', 'signing'], ['signed', 'signed'], ['filed', 'signed']])('refuses a version after a file whose signature is %s', async (signing, reason) => {
    const refused = { code: 'failed-precondition', details: { reason } };
    const change = () => store.tamper('contract-documents/n1', { signing: { ...RUNNING, state: signing } });
    // also when it gets there while the upload is checked
    state.onMetadata = change;
    await expect(register()).rejects.toMatchObject(refused);
    state.onMetadata = undefined;
    const before = everything();
    await expect(register()).rejects.toMatchObject(refused);
    expect(everything()).toEqual(before);
    expect(store.ids('contract-documents')).toEqual(['n1']);
  });
  describe('over a file that is signed, but could not be filed', () => {
    const SIGNED = { ...RUNNING, esignId: 'e1', state: 'signed' };
    const at = (iso: string) => ({ toDate: () => new Date(iso) });
    beforeEach(() => {
      store.tamper('contract-documents/n1', { signing: SIGNED });
      store.tamper('contracts/c1', { state: 'negotiating', documents: [{ docKey: 'n1', role: 'contract', title: 'Mandat', docState: 'final', sharedWithMembers: true }] });
      store.seed('esignList/e1', { tenantId: 'bkg', sourceRef: 'contract-document.n1', documentStatus: 'signed', signees: [], completionTime: at('2026-12-20T10:00:00Z') });
    });
    it('takes the signed file and files it', async () => {
      await expect(register({ docState: 'signed' })).resolves.toEqual({ ref: { docKey: 'n2', role: 'contract', title: 'Word', docState: 'signed' } });
      expect(file('n2')).toMatchObject({ priorVersionKey: 'n1', signing: { ...SIGNED, state: 'filed' } });
      expect(file('n1')).toMatchObject({ signing: { ...SIGNED, state: 'filed' } });
      expect(contract()).toMatchObject({ state: 'active', signingDate: '20261220' });
      expect(contract().documents).toEqual([{ docKey: 'n2', role: 'contract', title: 'Word', docState: 'signed' }]);
      // what comes after changes nothing
      const before = everything();
      await syncContractSigning('n1', { askDeepSign: true });
      expect(everything()).toEqual(before);
      await expect(register({ docKey: 'n3', docState: 'signed', priorVersionKey: 'n2' })).rejects.toMatchObject({ details: { reason: 'signed' } });
      expect(await register({ docState: 'signed' })).toMatchObject({ ref: { docKey: 'n2' } });
    });
    it.each(['draft', 'redline', 'final'])('refuses a file that is only %s', async (docState) => {
      await expect(register({ docState })).rejects.toMatchObject({ code: 'failed-precondition', details: { reason: 'signed' } });
      expect(store.ids('contract-documents')).toEqual(['n1']);
    });
    it('refuses one when the signed file was filed meanwhile', async () => {
      state.onMetadata = () => store.tamper('contract-documents/n1', { signing: { ...SIGNED, state: 'filed' } });
      await expect(register({ docState: 'signed' })).rejects.toMatchObject({ details: { reason: 'signed' } });
    });
  });
  it('replaces a signed file that was uploaded by hand, and one whose signature was withdrawn', async () => {
    store.tamper('contracts/c1', { documents: [{ docKey: 'n1', role: 'contract', title: 'Scan', docState: 'signed' }] });
    store.tamper('contract-documents/n1', { signing: { ...RUNNING, state: 'withdrawn' } });
    await expect(register()).resolves.toMatchObject({ ref: { docKey: 'n2' } });
  });
  it('answers a repeated request with the stored entry and changes nothing', async () => {
    const before = everything();
    const stored = { ref: { docKey: 'n1', role: 'contract', title: 'Mandat', docState: 'final' } };
    await expect(register({ docKey: 'n1', priorVersionKey: '' })).resolves.toEqual(stored);
    expect(everything()).toEqual(before);
    // registered by another request while the upload is checked
    state.onMetadata = () => {
      store.seed('contract-documents/n2', { contractKey: 'c1', version: '2', title: 'schneller' });
      store.tamper('contracts/c1', { documents: [{ docKey: 'n2', role: 'annex', title: 'schneller', docState: 'final' }] });
    };
    await expect(register()).resolves.toEqual({ ref: { docKey: 'n2', role: 'annex', title: 'schneller', docState: 'final' } });
    expect(file('n2')).toEqual({ contractKey: 'c1', version: '2', title: 'schneller' });
    expect(contract().documents).toHaveLength(1);
  });
  it('does not find the key of a file in another contract', async () => {
    const foreign = () => store.seed('contract-documents/n2', { contractKey: 'c9', version: '1' });
    state.onMetadata = foreign;
    await expect(register()).rejects.toMatchObject({ code: 'not-found' });
    state.onMetadata = undefined;
    await expect(register()).rejects.toMatchObject({ code: 'not-found' });
    expect(file('n2')).toEqual({ contractKey: 'c9', version: '1' });
    expect(contract().documents.map((d) => d['docKey'])).toEqual(['n1']);
    expect(state.files.has(PATH)).toBe(true);
  });
  describe('when the former version is already replaced', () => {
    const isChanged = { code: 'aborted', details: { reason: 'contract-changed' } };
    const replaceByAnother = () => {
      store.seed('contract-documents/up', { contractKey: 'c1', version: '2', priorVersionKey: 'n1' });
      store.tamper('contracts/c1', { documents: [{ docKey: 'up', role: 'contract', title: 'Andere', docState: 'draft' }] });
    };
    it('refuses, changes nothing and removes the uploaded file', async () => {
      replaceByAnother();
      const before = everything();
      await expect(register()).rejects.toMatchObject(isChanged);
      expect(everything()).toEqual(before);
      expect(state.files.has(PATH)).toBe(false);
    });
    it('also when that happens while the upload is checked', async () => {
      state.onMetadata = replaceByAnother;
      await expect(register()).rejects.toMatchObject(isChanged);
      expect(contract().documents.map((d) => d['docKey'])).toEqual(['up']);
      expect(state.files.has(PATH)).toBe(false);
    });
    it('answers a repeated request first, and keeps its file', async () => {
      const { ref } = await register() as { ref: object };
      await expect(register()).resolves.toEqual({ ref });
      expect(state.files.has(PATH)).toBe(true);
    });
    it('keeps the file when an equal request has registered it meanwhile', async () => {
      replaceByAnother();
      const run = store.runTransaction.bind(store);
      store.runTransaction = async (fn) => {
        try { return await run(fn); } finally { store.seed('contract-documents/n2', { contractKey: 'c1', fullPath: PATH }); }
      };
      await expect(register()).rejects.toMatchObject(isChanged);
      expect(state.files.has(PATH)).toBe(true);
    });
    it('still adds a file that replaces none', async () => {
      replaceByAnother();
      await register({ priorVersionKey: '' });
      expect(contract().documents.map((d) => d['docKey'])).toEqual(['up', 'n2']);
    });
  });
});

describe('onContractWritten', () => {
  type Parties = { partyPersonKeys: string[]; documents?: object[]; [field: string]: unknown };
  const stateOf = (over: Parties) => ({ tenants: ['bkg'], isStrictlyConfidential: false, confidentiality: 'internal', documents: [{ docKey: 'n1' }], ...over });
  const event = (before: Parties, after: Parties) => onContractWritten.run({
    params: { id: 'c1' }, data: { before: { data: () => stateOf(before) }, after: { data: () => stateOf(after) } },
  } as never);
  const file = (key: string, ...parties: string[]) => store.seed(`contract-documents/${key}`, { contractKey: 'c1', partyPersonKeys: parties });
  const partiesOf = (key: string) => store.dump(`contract-documents/${key}`)?.['partyPersonKeys'];
  const [a, b, c] = ['a', 'b', 'c'].map((key) => ({ partyPersonKeys: [key] }));

  beforeEach(() => seed({ 'contracts/c1': stateOf(c) }));

  it('writes the stamp of the contract on its files, in one transaction', async () => {
    file('n1', 'b');
    store.seed('contract-documents/foreign', { contractKey: 'c2', partyPersonKeys: ['x'] });
    await event(b, c);
    expect(store.dump('contract-documents/n1')).toMatchObject({ partyPersonKeys: ['c'], isStrictlyConfidential: false, confidentiality: 'internal', tenants: ['bkg'] });
    expect(partiesOf('foreign')).toEqual(['x']);
    expect(store.commits).toBe(1);
  });
  it('uses the contract of today when the events come in the wrong order', async () => {
    file('n1', 'a');
    await event(b, c);
    await event(a, b);
    expect(partiesOf('n1')).toEqual(['c']);
  });
  it('keeps the party of the newest file after two changes and an upload', async () => {
    // A→B, B→C, then n2 replaced n1; the event of the first change comes last
    const documents = [{ docKey: 'n2' }];
    store.tamper('contracts/c1', { documents });
    file('n1', 'a');
    file('n2', 'c');
    await event(b, c);
    await event(a, b);
    expect(partiesOf('n2')).toEqual(['c']);
    // a replaced file never gets a new party
    expect(partiesOf('n1')).toEqual([]);
  });
  it('gives no new party to a signed file that a newer version had already replaced', async () => {
    store.tamper('contracts/c1', { partyPersonKeys: ['a', 'c'], documents: [{ docKey: 'n3' }, { docKey: 'n2_signed' }] });
    file('n2', 'a');
    file('n3', 'a');
    store.tamper('contract-documents/n3', { priorVersionKey: 'n2' });
    file('n2_signed', 'a');
    store.tamper('contract-documents/n2_signed', { priorVersionKey: 'n2', signing: { ...RUNNING, state: 'filed' } });
    await event(a, c);
    expect([partiesOf('n3'), partiesOf('n2_signed')]).toEqual([['a', 'c'], ['a']]);
    // a signed file in its usual place follows the contract
    store.tamper('contracts/c1', { documents: [{ docKey: 'n2_signed' }] });
    store.remove('contract-documents/n3');
    await event(a, c);
    expect(partiesOf('n2_signed')).toEqual(['a', 'c']);
  });
  it('decides again when the contract changes while it writes', async () => {
    file('n1', 'a');
    store.tamper('contracts/c1', b);
    const read = store.read.bind(store);
    let isChanged = false;
    const run = store.runTransaction.bind(store);
    store.runTransaction = (fn) => run(async (tx) => {
      const result = await fn(tx);
      if (!isChanged) { isChanged = true; store.seed('contracts/c1', { ...read('contracts/c1')?.data, ...c }); }
      return result;
    });
    await event(a, b);
    expect(store.retries).toBe(1);
    expect(partiesOf('n1')).toEqual(['c']);
  });
  it('does nothing for a contract that no longer exists', async () => {
    file('n1', 'a');
    store.remove('contracts/c1');
    await expect(event(a, b)).resolves.toBeUndefined();
    expect(partiesOf('n1')).toEqual(['a']);
  });
  it('does nothing when no access field was changed', async () => {
    file('n1', 'a');
    await event(c, { ...c, notes: 'x' });
    expect(partiesOf('n1')).toEqual(['a']);
  });
  it('writes many files in several transactions', async () => {
    const keys = Array.from({ length: 401 }, (_, i) => `d${i}`);
    store.tamper('contracts/c1', { documents: keys.map((docKey) => ({ docKey })) });
    keys.forEach((key) => file(key, 'a'));
    await event(a, c);
    expect(keys.every((key) => String(partiesOf(key)) === 'c')).toBe(true);
    expect(store.commits).toBe(2);
  });
});
