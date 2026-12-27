import Handlebars from 'handlebars';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractPeople, ContractStandardFields } from '@okr/business-contract-util';
import { previewPayload } from '@okr/content-pdf-template-util';
import { AVATAR_INFO_SHAPE, AvatarInfo, CategoryListModel, Field, TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import { createFirestoreDeps } from '../workflow/firestore-deps';
import type { PostalAddress } from './contract-request.util';
import { firestoreGenerateDeps, GenerateDeps, prepareContractDocument } from './generate-contract';

// ── a small Firestore for the deps ──
const { store } = vi.hoisted(() => ({ store: { docs: {} as Record<string, Record<string, unknown>> } }));
vi.mock('firebase-admin/firestore', async (original) => {
  const snapOf = (path: string) => ({ id: path.split('/').pop(), exists: path in store.docs, data: () => store.docs[path] });
  const query = (name: string, filters: [string, unknown][]) => ({
    where: (field: string, _op: string, value: unknown) => query(name, [...filters, [field, value]]),
    limit: () => query(name, filters),
    get: async () => {
      const docs = Object.keys(store.docs).filter((path) => path.startsWith(`${name}/`) && path.split('/').length === 2)
        .map(snapOf).filter((snap) => filters.every(([field, value]) => snap.data()[field] === value));
      return { docs, empty: docs.length === 0 };
    },
  });
  const collection = (name: string): unknown => ({
    ...query(name, []),
    doc: (id: string) => ({ get: async () => snapOf(`${name}/${id}`), collection: (sub: string) => collection(`${name}/${id}/${sub}`) }),
  });
  return { ...(await original<typeof import('firebase-admin/firestore')>()), getFirestore: () => ({ collection }) };
});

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
  beforeEach(() => { store.docs = {}; });

  it('reads the records of the tenant only', async () => {
    store.docs = {
      'persons/anna': { tenants: ['bkg'], firstName: 'Anna', lastName: 'Muster' },
      'orgs/muster': { tenants: ['bkg'], name: 'Muster AG', type: 'legalEntity' },
      'resources/boot': { tenants: ['other'], name: 'Boot' },
    };
    expect(await deps.readParty('person', 'anna', 'bkg')).toEqual({ ...RECORDS['person.anna'], label: 'Anna Muster' });
    expect(await deps.readParty('org', 'muster', 'bkg')).toEqual({ ...RECORDS['org.muster'], type: 'legalEntity', label: 'Muster AG' });
    expect(await deps.readParty('resource', 'boot', 'bkg')).toBeUndefined();
    expect(await deps.readParty('person', 'muster', 'bkg')).toBeUndefined();
  });
  it('reads a template and its version', async () => {
    store.docs = { 'templates/t1': { name: 'Mandat' }, 'templates/t1/versions/2': { html: 'x' } };
    expect(await deps.readTemplate('t1')).toMatchObject({ okey: 't1', name: 'Mandat' });
    expect(await deps.readVersion('t1', 2)).toMatchObject({ html: 'x' });
    expect(await deps.readTemplate('t2')).toBeUndefined();
    expect(await deps.readVersion('t1', 3)).toBeUndefined();
  });
  it('reads addresses of persons and organisations', async () => {
    const postal = { addressChannel: 'postal', isArchived: false, isFavorite: true, streetName: 'Seestrasse', streetNumber: '1', zipCode: '8712', city: 'Stäfa', countryCode: 'DE' };
    store.docs = {
      'addresses/1': { ...postal, parentKey: 'org.muster', tenants: ['bkg'] },
      'addresses/2': { ...postal, parentKey: 'person.anna', tenants: ['other'] },
      'addresses/3': { addressChannel: 'email', isArchived: false, email: 'anna@example.com', parentKey: 'person.anna', tenants: ['bkg'] },
    };
    expect(await deps.readPostal('org.muster', 'bkg')).toEqual({ street: 'Seestrasse 1', zipCity: '8712 Stäfa', countryCode: 'DE' });
    expect(await deps.readPostal('person.anna', 'bkg')).toBeUndefined();
    // a contract request prints the address without its country, as before
    expect(await createFirestoreDeps().postalAddressFor('anna', 'other')).toEqual({ street: 'Seestrasse 1', zipCity: '8712 Stäfa' });
    expect(await createFirestoreDeps().postalAddressFor('anna', 'bkg')).toBeUndefined();
    expect(await deps.readEmail('anna', 'bkg')).toBe('anna@example.com');
    expect(await deps.readEmail('bruno', 'bkg')).toBe('');
  });
  it('prefers the list of the tenant to the shared one', async () => {
    store.docs = {
      'categories/1': { name: 'art', tenants: ['system'], items: [] },
      'categories/2': { name: 'art', tenants: ['other'], items: [] },
    };
    expect(await deps.readCategory('art', 'bkg')).toMatchObject({ tenants: ['system'] });
    store.docs['categories/3'] = { name: 'art', tenants: ['bkg'], items: [] };
    expect(await deps.readCategory('art', 'bkg')).toMatchObject({ tenants: ['bkg'] });
    store.docs['categories/3']['isArchived'] = true;
    expect(await deps.readCategory('art', 'bkg')).toMatchObject({ tenants: ['system'] });
  });
  it('translates a label, in German when the language has none', async () => {
    store.docs = { 'i18nDefault/1': { module: 'business/contract/feature', key: 'art.a.label', de: 'Erste', fr: 'Première', it: '' } };
    const key = '@business/contract/feature.art.a.label';
    expect(await deps.translate(key, 'bkg', 'fr')).toBe('Première');
    expect(await deps.translate(key, 'bkg', 'it')).toBe('Erste');
    expect(await deps.translate(`${key}x`, 'bkg', 'de')).toBe('');
  });
});
