import { describe, expect, it } from 'vitest';
import { LONG_NAME_LENGTH } from '@okr/shared-constants';
import type { AvatarInfo, ContractModel, Field, GeneratedInfo, TemplateModel, TemplateVersionModel } from '@okr/shared-models';
import type { ChainDoc } from './contract-generated.util';
import {
  answersFor, areSameAnswers, canLeaveStep, changeAnswers, changeRecipient, changeStandard, firstStep, generateInput, hasChanged, hasUnsaved, historyAfterSave, isOffered, keepAnswers,
  newVersionData, newVersionHints, offeredTemplates, openDetails, peopleChoicesOf, overlongAnswers, peopleFrom, peopleWithAccess, presetName, presetPeople, presetSender, standardFrom, startAnswers, stepAfter, stepBefore, togglePerson, type TemplateAnswers, type WizardData, type WizardEntries,
} from './contract-wizard.util';

const avatar = (key: string, name1: string, name2: string, modelType: AvatarInfo['modelType']) =>
  ({ key, name1, name2, modelType, type: '', subType: '', label: '' }) as AvatarInfo;
const org = avatar('muster', '', 'Muster AG', 'org');
const own = avatar('own', '', 'Eigene GmbH', 'org');
const anna = avatar('anna', 'Anna', 'Muster', 'person');
const bea = avatar('bea', 'Bea', 'Beispiel', 'person');
const me = avatar('me', 'Max', 'Eigen', 'person');

const field = (key: string, type = 'text', extra: object = {}) => ({ id: key, key, type, label: key, order: 0, width: 'full', ...extra }) as unknown as Field;
const fields = [field('hourlyRate', 'number'), field('scope'), field('coach', 'person'), field('topic', 'category', { allowOther: true })];
const template = { okey: 't1', name: 'Beratungsvertrag', category: 'contract', currentVersion: 2, isArchived: false, contractType: 'mandate' } as unknown as TemplateModel;
const version = { version: 2, status: 'published', fields } as unknown as TemplateVersionModel;

const emptyStandard = standardFrom({}, undefined, undefined);
const empty: WizardData = { people: {}, standard: emptyStandard, answers: {} };
const complete: WizardData = {
  template, version,
  people: { recipient: org, contact: anna, sender: own, signers: [{ side: 'theirs', person: anna }, { side: 'ours', person: me }] },
  standard: standardFrom({}, template, org),
  answers: { scope: 'Coaching' },
};

describe('firstStep', () => {
  it('skips the choice of the template when there is one, or for a new version', () => {
    expect(firstStep(1, false)).toBe('parties');
    expect(firstStep(3, false)).toBe('template');
    expect(firstStep(3, true)).toBe('details');
    expect(firstStep(3, true, true)).toBe('parties');
    expect(firstStep(0, false)).toBe('template');
  });

  it('knows the neighbouring steps', () => {
    expect(stepAfter('template')).toBe('parties');
    expect(stepAfter('preview')).toBe('preview');
    expect(stepBefore('parties')).toBe('template');
    expect(stepBefore('template')).toBe('template');
  });
});

describe('presetPeople', () => {
  it('presets the contact person and the current user as signers', () => {
    expect(presetPeople({ recipient: org, contact: anna }, me).signers).toEqual([{ side: 'theirs', person: anna }, { side: 'ours', person: me }]);
  });
  it('drops the contact person of a person, who signs', () => {
    expect(presetPeople({ recipient: anna, contact: bea }, me)).toMatchObject({ contact: undefined, signers: [{ side: 'theirs', person: anna }, { side: 'ours', person: me }] });
  });
  it('keeps the signers that are there', () => {
    expect(presetPeople({ recipient: org, contact: anna, signers: [{ side: 'theirs', person: bea }] }, me).signers)
      .toEqual([{ side: 'theirs', person: bea }, { side: 'ours', person: me }]);
  });
  it('presets nobody when nobody is known', () => {
    expect(presetPeople({ recipient: org }, undefined).signers).toEqual([]);
  });
  it('lets a person who is the sender sign, not the current user', () => {
    expect(presetPeople({ recipient: anna, sender: bea }, me).signers).toEqual([{ side: 'theirs', person: anna }, { side: 'ours', person: bea }]);
  });
});

describe('peopleWithAccess', () => {
  it('names the people who are a party, whichever side they are on, and nobody twice', () => {
    expect(peopleWithAccess({ recipient: anna, sender: me })).toEqual([anna, me]);
    expect(peopleWithAccess({ recipient: org, contact: anna, sender: me })).toEqual([me]);
    expect(peopleWithAccess({ recipient: anna, sender: anna })).toEqual([anna]);
  });
  it('names nobody for organisations', () => {
    expect(peopleWithAccess({ recipient: org, contact: anna, sender: own })).toEqual([]);
    expect(peopleWithAccess({})).toEqual([]);
  });
});

describe('presetSender', () => {
  it('proposes the own organisation, also to the owner', () => {
    expect(presetSender(own, me, false)).toEqual(own);
    expect(presetSender(own, me, true)).toEqual(own);
  });
  it('proposes the owner to themself when there is no organisation, and nobody to anybody else', () => {
    expect(presetSender(undefined, me, true)).toEqual(me);
    expect(presetSender(undefined, me, false)).toBeUndefined();
  });
});

describe('peopleFrom', () => {
  it('presets the own organisation as sender, and what the user chose wins', () => {
    expect(peopleFrom({ recipient: org }, me, own).sender).toEqual(own);
    expect(peopleFrom({ recipient: org, sender: org }, me, own).sender).toEqual(org);
  });
  it('does not bring back a signer the user removed', () => {
    expect(peopleFrom({ recipient: anna, ours: [], theirs: [] }, me, own).signers).toEqual([]);
    expect(peopleFrom({ recipient: anna, ours: [] }, me, own).signers).toEqual([{ side: 'theirs', person: anna }]);
  });
  it('follows the contact person until the user changes the signers', () => {
    expect(peopleFrom({ recipient: org, contact: bea }, me, own).signers?.[0]).toEqual({ side: 'theirs', person: bea });
    expect(peopleFrom({ recipient: org, contact: bea, theirs: [anna] }, me, own).signers?.[0]).toEqual({ side: 'theirs', person: anna });
  });
  it('drops the contact person with the recipient, also from an organisation to a person and back', () => {
    const toPerson = changeRecipient({ recipient: org, contact: bea }, anna);
    expect(peopleFrom(toPerson, me, own)).toMatchObject({ recipient: anna, contact: undefined });
    expect(peopleFrom(toPerson, me, own).signers?.[0]).toEqual({ side: 'theirs', person: anna });
    expect(peopleFrom(changeRecipient(toPerson, org), me, own).contact).toBeUndefined();
  });
  it('drops the signers of the former recipient too, and presets those of the new one', () => {
    const choices = { recipient: org, contact: anna, theirs: [anna, bea], ours: [me, bea] };
    const theirsOf = (recipient: AvatarInfo) => peopleFrom(changeRecipient(choices, recipient), me, own).signers?.filter((signer) => signer.side === 'theirs');
    expect(theirsOf(avatar('b', '', 'B AG', 'org'))).toEqual([]);
    expect(theirsOf(avatar('carl', 'Carl', 'Neu', 'person'))?.map((signer) => signer.person.key)).toEqual(['carl']);
    expect(changeRecipient(choices, own).ours).toEqual([me, bea]);
  });
  it('keeps the contact person and the signers when the same recipient is chosen again', () => {
    const choices = { recipient: org, contact: bea, theirs: [anna] };
    expect(changeRecipient(choices, { ...org })).toEqual(choices);
  });
  it('adds a signer once', () => {
    expect(togglePerson([anna], bea, true)).toEqual([anna, bea]);
    expect(togglePerson([anna], { ...anna }, true)).toEqual([anna]);
    expect(togglePerson([anna, bea], anna, false)).toEqual([bea]);
  });
});

describe('the standard fields', () => {
  it('names the contract after the recipient', () => {
    expect(presetName('Beratungsvertrag', org)).toBe('Beratungsvertrag – Muster AG');
    expect(presetName('Beratungsvertrag', anna)).toBe('Beratungsvertrag – Anna Muster');
  });
  it('cuts a long name between two words and never beyond the limit', () => {
    const name = presetName('Beratungsvertrag', avatar('x', '', 'Verein der Freundinnen und Freunde '.repeat(5).trim(), 'org'));
    expect(name.length).toBeLessThanOrEqual(LONG_NAME_LENGTH);
    expect(name).toMatch(/(Verein|der|Freundinnen|und|Freunde)$/);
    expect(presetName('x'.repeat(98), org)).toBe('x'.repeat(98));
    expect(presetName('Vertrag', avatar('y', '', 'y'.repeat(200), 'org'))).toHaveLength(LONG_NAME_LENGTH);
  });
  it('does not cut a character in two', () => {
    const name = presetName('Vertrag', avatar('e', '', '😀'.repeat(80), 'org'));
    expect(name.length).toBeLessThanOrEqual(LONG_NAME_LENGTH);
    expect(name).not.toMatch(/[\uD800-\uDBFF]$/);
  });
  it('follows the recipient and the template until the user edits a field', () => {
    expect(standardFrom({}, template, anna)).toMatchObject({ name: 'Beratungsvertrag – Anna Muster', contractType: 'mandate', confidentiality: 'internal' });
    expect(standardFrom({ name: 'Eigener Name' }, template, anna).name).toBe('Eigener Name');
    expect(standardFrom({ name: '' }, template, anna).name).toBe('');
    expect(standardFrom({ contractType: 'loan' }, template, anna).confidentiality).toBe('confidential');
    expect(standardFrom({ contractType: 'loan', confidentiality: 'internal' }, template, anna).confidentiality).toBe('internal');
  });
  it('records only the fields the user changed', () => {
    const shown = standardFrom({}, template, org);
    const choices = changeStandard({}, shown, { ...shown, startDate: '20270101' });
    expect(choices).toEqual({ startDate: '20270101' });
    expect(standardFrom(choices, template, anna).name).toBe('Beratungsvertrag – Anna Muster');
    expect(changeStandard(choices, shown, shown)).toBe(choices);
  });
});

describe('canLeaveStep', () => {
  const withOrgButNoContact: WizardData = { ...complete, people: { ...complete.people, contact: undefined } };
  it('waits for what the step asks', () => {
    expect(canLeaveStep('parties', withOrgButNoContact, true)).toBe(false);
    expect(canLeaveStep('parties', complete, false)).toBe(true);
    expect(canLeaveStep('details', complete, false)).toBe(false);
    expect(canLeaveStep('details', complete, true)).toBe(true);
    expect(canLeaveStep('details', { ...complete, standard: { ...complete.standard, name: ' ' } }, true)).toBe(false);
    expect(canLeaveStep('template', empty, true)).toBe(false);
    expect(canLeaveStep('template', complete, false)).toBe(true);
  });
  it('stops at a text the server refuses for its length', () => {
    expect(canLeaveStep('details', { ...complete, answers: { scope: 'x'.repeat(5001) } }, true)).toBe(false);
  });
});

describe('overlongAnswers', () => {
  it('names the fields that are too long, free texts by their field', () => {
    expect(overlongAnswers(fields, { scope: 'x'.repeat(5000), hourlyRate: 5 })).toEqual([]);
    expect(overlongAnswers(fields, { scope: 'x'.repeat(5001), topicOther: 'x'.repeat(5001), unknown: 'x'.repeat(9000) })).toEqual([
      { key: 'scope', max: 5000 }, { key: 'topic', max: expect.any(Number) },
    ]);
  });
});

describe('openDetails', () => {
  const named = (name: string) => ({ ...complete, standard: { ...complete.standard, name } });
  it('tells what is missing from what is wrong', () => {
    const data = { ...named(' '), answers: { hourlyRate: 'abc' } };
    expect(openDetails(data, false, ['hourlyRate', 'scope'], [])).toEqual({ missing: ['contract.name', 'scope'], toCheck: ['hourlyRate'] });
  });
  it('names a person that was typed but not picked from the list', () => {
    const data = { ...complete, answers: { coach: 'Ann' } };
    expect(openDetails(data, false, [], ['coach'])).toEqual({ missing: [], toCheck: ['coach'] });
    expect(openDetails(data, false, [], [])).toEqual({ missing: [], toCheck: [] });
    expect(openDetails({ ...complete, answers: { coach: 'Anna', coachKey: 'anna' } }, false, [], ['coach'])).toEqual({ missing: [], toCheck: [] });
  });
  it('trusts the form when it is valid', () => {
    expect(openDetails(complete, true, ['scope'], ['coach'])).toEqual({ missing: [], toCheck: [] });
  });
});

describe('hasUnsaved', () => {
  const nothing: WizardEntries = { template, people: {}, standard: {}, answers: [] };
  it('asks only for something the user entered', () => {
    expect(hasUnsaved(nothing, false)).toBe(false);
    expect(hasUnsaved({ ...nothing, people: { recipient: org } }, true)).toBe(false);
    expect(hasUnsaved({ ...nothing, answers: [{ scope: '', hourlyRate: null, tags: [], ok: false }] }, false)).toBe(false);
  });
  it.each<[string, Partial<WizardEntries>]>([
    ['the recipient', { people: { recipient: org } }],
    ['another sender', { people: { sender: org } }],
    ['an own signer', { people: { ours: [me, bea] } }],
    ['a removed signer', { people: { ours: [] } }],
    ['a date', { standard: { startDate: '20270101' } }],
    ['the contract type', { standard: { contractType: 'loan' } }],
    ['the confidentiality', { standard: { confidentiality: 'confidential' } }],
    ['an answer', { answers: [{ scope: 'x' }] }],
    ['an answer for a template chosen before', { answers: [{}, { scope: 'x' }] }],
  ])('counts %s alone', (_name, entered) => {
    expect(hasUnsaved({ ...nothing, ...entered }, false)).toBe(true);
  });
  it('does not count a recipient change that leaves nothing, or a field set back to its preset', () => {
    expect(hasUnsaved({ ...nothing, people: { contact: undefined, theirs: undefined } }, false)).toBe(false);
    expect(hasUnsaved({ ...nothing, standard: { startDate: '', contractType: 'mandate' } }, false)).toBe(false);
  });
});

describe('the answers while the user moves between the steps', () => {
  it('are not valid before the form has reported it', () => {
    const chosen = startAnswers();
    expect(chosen.isValid).toBe(false);
  });
  it('stay with the picked records and the free texts, and keep the reported validity', () => {
    const typed = { coach: 'Anna Muster', coachKey: 'anna', topic: '__other__', topicOther: 'Rudern', _jsToken: '', _wizard: '' };
    let state = startAnswers();
    state = { ...state, isValid: false };               // built: a required field is empty
    state = changeAnswers(fields, state, typed);
    state = { ...state, isValid: true };                // reported after the change
    // step 4 and back: the form is built again from `answers`
    expect(state).toEqual({ answers: { coach: 'Anna Muster', coachKey: 'anna', topic: '__other__', topicOther: 'Rudern' }, isValid: true, isEdited: true });
  });
  it('are not edited by a form that reports its empty fields', () => {
    const built = changeAnswers(fields, startAnswers({ scope: 'a' }), { scope: 'a', hourlyRate: null, coach: '' });
    expect(built.isEdited).toBe(false);
    expect(changeAnswers(fields, built, { scope: '', hourlyRate: null }).isEdited).toBe(true);
    expect(areSameAnswers({ tags: ['a'] }, { tags: ['a', 'b'] })).toBe(false);
  });
  it('take over what still fits when the template changes, and wait for the form again', () => {
    expect(startAnswers({ scope: 'a' })).toEqual({ answers: { scope: 'a' }, isValid: false, isEdited: false });
  });
});

/** stands for `carryOverAnswers` */
const carryOver = (to: Field[], previous: Record<string, unknown>) => Object.fromEntries(Object.entries(previous).filter(([key]) => to.some((f) => f.key === key)));

describe('the answers of several templates', () => {
  const others = [field('scope'), field('place')];
  const edited = (answers: Record<string, unknown>) => ({ answers, isValid: true, isEdited: true });
  const keptA: TemplateAnswers[] = keepAnswers([], 'a', fields, edited({ scope: 'Coaching', coach: 'Ann', topic: 'x' }));

  it('come back with their template, and wait for the form again', () => {
    const kept = keepAnswers(keptA, 'b', others, edited({ place: 'Zug' }));
    expect(answersFor(kept, 'a', fields, carryOver)).toEqual({ answers: { scope: 'Coaching', coach: 'Ann', topic: 'x' }, isValid: false, isEdited: true });
  });
  it('are carried over to a template without answers of its own', () => {
    expect(answersFor(keptA, 'b', others, carryOver)).toEqual({ answers: { scope: 'Coaching' }, isValid: false, isEdited: false });
    expect(answersFor([], 'b', others, carryOver).answers).toEqual({});
  });
  it('do not count as own ones where they were only carried over', () => {
    const kept = keepAnswers(keptA, 'b', others, answersFor(keptA, 'b', others, carryOver));
    expect(kept).toEqual(keptA);
    // a third template gets them from the one the user filled in
    expect(answersFor(kept, 'c', [field('coach')], carryOver).answers).toEqual({ coach: 'Ann' });
  });
  it('are carried over from the template that was edited last', () => {
    const kept = keepAnswers(keepAnswers(keptA, 'b', others, edited({ scope: 'neu' })), 'a', fields, edited({ scope: 'zuletzt' }));
    expect(kept).toHaveLength(2);
    expect(answersFor(kept, 'c', others, carryOver).answers).toEqual({ scope: 'zuletzt' });
  });
  it('survive half filled in a newer version, where the field still has the same type', () => {
    const older = [...fields, field('gone'), field('changed'), field('list', 'category', { categoryName: 'a' }), field('many', 'category', { display: 'checkboxes' }), field('free', 'category', { allowOther: true })];
    const newer = [...fields, field('changed', 'number'), field('list', 'category', { categoryName: 'b' }), field('many', 'category', { display: 'radio' }), field('free', 'category'), field('added')];
    const answers = { hourlyRate: -5, coach: 'Anna', coachKey: 'anna', topic: 'other', topicOther: '', gone: 'x', changed: 'x', list: 'x', many: ['x'], free: 'other', freeOther: 'x' };
    expect(answersFor(keepAnswers([], 'a', older, edited(answers)), 'a', newer, carryOver).answers)
      .toEqual({ hourlyRate: -5, coach: 'Anna', coachKey: 'anna', topic: 'other', topicOther: '' });
  });
  it('do not take a companion value for a field that has its key now', () => {
    const kept = keepAnswers([], 'a', [field('coach', 'person')], edited({ coach: 'Anna', coachKey: 'anna' }));
    expect(answersFor(kept, 'a', [field('coach', 'person'), field('coachKey')], carryOver).answers).toEqual({ coach: 'Anna' });
  });
});

describe('offeredTemplates', () => {
  const loaded = (key: string, v: Partial<TemplateVersionModel> | undefined, hasFailed = false) =>
    ({ template: { ...template, okey: key } as TemplateModel, version: v && ({ ...version, ...v } as TemplateVersionModel), hasFailed });
  type Loaded = ReturnType<typeof loaded>[];
  const fromServer = (...items: Loaded) => ({ loaded: items, fromCache: false, failed: false });
  const fromCache = (...items: Loaded) => ({ loaded: items, fromCache: true, failed: false });

  it('list: offers what has a form, and trusts the list of the server', () => {
    const list = offeredTemplates(fromServer(loaded('a', {}), loaded('b', { fields: [] })), true);
    expect(list.entries.map((entry) => entry.template.okey)).toEqual(['a']);
    expect(list).toMatchObject({ state: 'list', hasFailed: false, isConfirmed: true });
  });
  it('list: shows what the cache knows, without deciding on it', () => {
    expect(offeredTemplates(fromCache(loaded('a', {})), true)).toMatchObject({ state: 'list', hasFailed: false, isConfirmed: false });
    expect(offeredTemplates(fromServer(loaded('a', {}), loaded('b', { status: 'draft' })), true)).toMatchObject({ state: 'list', isConfirmed: false });
  });
  it('list: says when a version is missing, whether reading failed or found nothing', () => {
    expect(offeredTemplates(fromServer(loaded('a', {}), loaded('b', undefined)), true)).toMatchObject({ state: 'list', hasFailed: true, isConfirmed: false });
    expect(offeredTemplates(fromServer(loaded('a', {}), loaded('b', undefined, true)), true)).toMatchObject({ state: 'list', hasFailed: true, isConfirmed: false });
  });
  it('none: only when everything was read', () => {
    expect(offeredTemplates(fromServer(), true)).toEqual({ state: 'none', entries: [], hasFailed: false, isConfirmed: true });
    expect(offeredTemplates(fromServer(loaded('a', { fields: [] })), false).state).toBe('none');
  });
  it('loading: while the server may still answer', () => {
    expect(offeredTemplates(undefined, true)).toEqual({ state: 'loading', entries: [], hasFailed: false, isConfirmed: false });
    expect(offeredTemplates(fromCache(), true)).toMatchObject({ state: 'loading', hasFailed: false });
    expect(offeredTemplates(fromCache(loaded('a', { fields: [] })), true).state).toBe('loading');
  });
  it('failed: when reading failed, also while waiting', () => {
    expect(offeredTemplates({ loaded: [], fromCache: false, failed: true }, true)).toEqual({ state: 'failed', entries: [], hasFailed: true, isConfirmed: false });
    expect(offeredTemplates(fromCache(loaded('a', undefined)), true)).toMatchObject({ state: 'failed', hasFailed: true });
  });
  it('failed: when there is nothing to wait for any more, so that it never loads forever', () => {
    expect(offeredTemplates(undefined, false)).toMatchObject({ state: 'failed', hasFailed: true });
    expect(offeredTemplates(fromCache(), false)).toMatchObject({ state: 'failed', hasFailed: true });
  });
});

describe('offeredTemplates while the templates are read again', () => {
  const failed = (loaded: { template: TemplateModel; version: TemplateVersionModel | undefined; hasFailed: boolean }[]) => ({ loaded, fromCache: true, failed: true });
  it('keeps the list that is there', () => {
    expect(offeredTemplates(failed([{ template, version, hasFailed: false }]), true, true))
      .toEqual({ state: 'list', entries: [{ template, version }], hasFailed: false, isConfirmed: false });
  });
  it('is loading when there is none', () => {
    expect(offeredTemplates(failed([]), true, true)).toEqual({ state: 'loading', entries: [], hasFailed: false, isConfirmed: false });
  });
  it('ends when nothing answers', () => {
    expect(offeredTemplates(failed([]), false, true)).toMatchObject({ state: 'failed', hasFailed: true });
  });
});

describe('generateInput', () => {
  it('builds the request', () => {
    expect(generateInput(complete)).toEqual({ templateKey: 't1', templateVersion: 2, standard: complete.standard, people: complete.people, answers: { scope: 'Coaching' } });
  });
  it('leaves out a missing contact person and everything that is no field', () => {
    const input = generateInput({ ...complete, people: { ...complete.people, recipient: anna, contact: undefined }, answers: { scope: 'a', _jsToken: 'x', coachKey: 'anna' } });
    expect(input?.people).not.toHaveProperty('contact');
    expect(input?.answers).toEqual({ scope: 'a', coachKey: 'anna' });
  });
  it('is undefined while something is missing', () => {
    expect(generateInput(empty)).toBeUndefined();
    expect(generateInput({ ...complete, people: { ...complete.people, sender: undefined } })).toBeUndefined();
  });
});

describe('isOffered', () => {
  it('offers published contract templates with fields', () => {
    expect(isOffered(template, version)).toBe(true);
    expect(isOffered({ ...template, isArchived: true } as TemplateModel, version)).toBe(false);
    expect(isOffered({ ...template, category: 'invoice' } as unknown as TemplateModel, version)).toBe(false);
    expect(isOffered({ ...template, currentVersion: 0 } as TemplateModel, version)).toBe(false);
    expect(isOffered(template, undefined)).toBe(false);
    expect(isOffered(template, { ...version, status: 'draft' } as TemplateVersionModel)).toBe(false);
    expect(isOffered(template, { ...version, fields: [] } as unknown as TemplateVersionModel)).toBe(false);
    expect(isOffered(template, { ...version, fields: undefined } as unknown as TemplateVersionModel)).toBe(false);
  });
});

describe('historyAfterSave', () => {
  it('goes back to the page before the wizard, never to the wizard', () => {
    expect(historyAfterSave(['/contract/all/c-contracts', '/contract/new'], '/contract/detail/k')).toEqual(['/contract/all/c-contracts', '/contract/detail/k']);
    expect(historyAfterSave([], '/contract/detail/k')).toEqual(['/contract/detail/k']);
  });
  it('names the contract once when the wizard was opened there', () => {
    expect(historyAfterSave(['/contract/detail/k', '/contract/new-version/k'], '/contract/detail/k')).toEqual(['/contract/detail/k']);
  });
});

describe('a new version', () => {
  const generatedInfo = (templateVersion: number, over: Partial<GeneratedInfo> = {}): GeneratedInfo => ({
    templateKey: 't1', templateVersion, answers: { honorar: 500, removed: 'x' }, recipient: org, contact: anna, sender: own,
    signers: [{ side: 'theirs', person: anna }, { side: 'ours', person: me }], ...over,
  });
  const uploaded: ChainDoc = { okey: 'd3', priorVersionKey: 'd2', version: '3', mimeType: 'application/pdf' };
  const generatedWith = (templateVersion: number, over: Partial<GeneratedInfo> = {}): ChainDoc =>
    ({ okey: 'd2', priorVersionKey: '', version: '2', mimeType: 'application/pdf', generated: generatedInfo(templateVersion, over) });
  const generatedWithV2 = generatedWith(2);
  const generatedWithV3 = generatedWith(3);
  const chain = [uploaded, generatedWithV2];
  const contract = {
    okey: 'c1', name: 'Mandat', contractType: 'mandate', contractNumber: 'M-1', startDate: '20270101', endDate: '20271231', confidentiality: 'confidential',
    parties: [{ role: 'internal', avatar: own }, { role: 'counterparty', avatar: org }],
  } as unknown as ContractModel;
  const tpl = { ...template, currentVersion: 3 } as TemplateModel;
  const v3 = { version: 3, status: 'published', fields: [field('honorar', 'number'), field('neu'), field('isNew', 'checkbox')] } as unknown as TemplateVersionModel;
  const data = newVersionData(contract, chain, tpl, v3, carryOver);

  it('starts with the saved answers, the contract of today and the file it replaces', () => {
    expect(newVersionData(contract, chain, tpl, v3, carryOver).answers).toEqual({ honorar: 500 });
    expect(newVersionData(contract, chain, tpl, v3, carryOver).standard.endDate).toBe(contract.endDate);
    expect(newVersionData(contract, chain, tpl, v3, carryOver).baseDocKey).toBe(chain[0].okey);
    expect(data.standard).toEqual({ name: 'Mandat', contractType: 'mandate', contractNumber: 'M-1', startDate: '20270101', endDate: '20271231', confidentiality: 'confidential' });
    expect(data).toMatchObject({ template: tpl, version: v3 });
  });
  it('fills what an old contract does not have', () => {
    expect(newVersionData({ okey: 'c1', name: 'Alt', contractType: 'loan' } as unknown as ContractModel, chain, tpl, v3, carryOver).standard)
      .toEqual({ name: 'Alt', contractType: 'loan', contractNumber: '', startDate: '', endDate: '', confidentiality: 'confidential' });
  });
  it('takes the people of the newest generated file, also when they are chosen again', () => {
    expect(data.people).toEqual({ recipient: org, contact: anna, sender: own, signers: [{ side: 'theirs', person: anna }, { side: 'ours', person: me }] });
    expect(peopleFrom(peopleChoicesOf(data.people), bea, org)).toEqual(data.people);
    const withBea = { ...contract, parties: [{ role: 'internal', avatar: own }, { role: 'counterparty', avatar: bea }] } as ContractModel;
    const person = newVersionData(withBea, [generatedWith(2, { recipient: bea, contact: undefined })], tpl, v3, carryOver).people;
    expect(person.recipient).toEqual(bea);
    expect('contact' in person).toBe(false);
  });
  it('knows what the contract was like', () => {
    expect(data.base).toEqual({ standard: data.standard, parties: [{ role: 'internal', modelType: 'org', key: own.key }, { role: 'counterparty', modelType: 'org', key: org.key }] });
    // as stored, also where the wizard proposes something else
    const old = newVersionData({ okey: 'c1', name: 'Alt', contractType: 'loan' } as unknown as ContractModel, chain, tpl, v3, carryOver);
    expect(old.base?.standard.confidentiality).toBe('internal');
  });
  describe('when a party was replaced by hand', () => {
    const withParties = (...parties: [string, AvatarInfo][]) => ({ ...contract, parties: parties.map(([role, avatar]) => ({ role, avatar })) }) as ContractModel;
    const peopleOf = (changed: ContractModel) => newVersionData(changed, chain, tpl, v3, carryOver).people;
    const ours = [{ side: 'ours', person: me }];
    const theirs = [{ side: 'theirs', person: anna }];
    it('leaves out the former recipient with the contact and the signers', () => {
      expect(peopleOf(withParties(['internal', own], ['counterparty', bea]))).toEqual({ sender: own, signers: ours });
    });
    it('leaves out the former sender with the signers, and does not propose another one', () => {
      const people = peopleOf(withParties(['internal', { ...org, key: 'other' }], ['counterparty', org]));
      expect(people).toEqual({ recipient: org, contact: anna, signers: theirs });
      const shown = peopleFrom(peopleChoicesOf(people), me, undefined);
      expect(shown.sender).toBeUndefined();
      expect(shown.signers).toEqual(theirs);
    });
    it('looks at the role and at the kind of record', () => {
      expect(peopleOf(withParties(['internal', own], ['guarantor', org])).recipient).toBeUndefined();
      expect(peopleOf(withParties(['internal', own], ['counterparty', { ...org, modelType: 'person' }])).recipient).toBeUndefined();
      expect(peopleOf({ ...contract, parties: undefined } as unknown as ContractModel)).toEqual({ signers: [] });
    });
    it('keeps a recipient who got company', () => {
      expect(peopleOf(withParties(['internal', own], ['counterparty', bea], ['counterparty', org]))).toEqual(data.people);
    });
    it('says so', () => {
      expect(newVersionHints(withParties(['internal', own], ['counterparty', bea]), [generatedWithV3], 3)).toEqual(['partiesChanged']);
      expect(newVersionHints(withParties(['counterparty', org]), [uploaded, generatedWithV2], 3)).toEqual(['uploadedNewer', 'partiesChanged', 'templateChanged']);
    });
  });
  it('says what differs from the last version', () => {
    expect(newVersionHints(contract, [generatedWithV2], 3)).toEqual(['templateChanged']);
    expect(newVersionHints(contract, [uploaded, generatedWithV3], 3)).toEqual(['uploadedNewer']);
    expect(newVersionHints(contract, [uploaded, generatedWithV2], 3)).toEqual(['uploadedNewer', 'templateChanged']);
    expect(newVersionHints(contract, [generatedWithV3], 3)).toEqual([]);
    expect(newVersionHints(contract, [], 3)).toEqual([]);
  });
  it('has nothing to lose until something differs from what was loaded', () => {
    expect(hasChanged(data, { ...data, answers: { ...data.answers } })).toBe(false);
    // the form reports its empty fields too
    expect(hasChanged(data, { ...data, answers: { honorar: 500, neu: '', isNew: false } })).toBe(false);
    expect(hasChanged(data, { ...data, answers: { honorar: 500, isNew: true } })).toBe(true);
    expect(hasChanged(data, { ...data, answers: { honorar: 600 } })).toBe(true);
    expect(hasChanged(data, { ...data, answers: {} })).toBe(true);
    expect(hasChanged(data, { ...data, standard: { ...data.standard, endDate: '' } })).toBe(true);
    expect(hasChanged(data, { ...data, people: { ...data.people, contact: bea } })).toBe(true);
    expect(hasChanged(data, { ...data, people: { ...data.people, signers: [{ side: 'theirs', person: anna }] } })).toBe(true);
    expect(hasChanged(data, { ...data, people: { ...data.people, sender: { ...own, modelType: 'person' } } })).toBe(true);
    // the wizard lists the signers by side
    expect(hasChanged(data, { ...data, people: { ...data.people, signers: [...(data.people.signers ?? [])].reverse() } })).toBe(false);
    // the same person under a new name is no change of the user
    expect(hasChanged(data, { ...data, people: { ...data.people, contact: { ...anna, name2: 'Neu' } } })).toBe(false);
  });
});
