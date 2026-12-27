import { describe, expect, it } from 'vitest';
import { AVATAR_INFO_SHAPE, AvatarInfo, ContractDocumentRef, ContractModel, ContractParty, GeneratedInfo, SigningState } from '@okr/shared-models';
import {
  ChainDoc, collectChainDocs, contractBaseOf, ContractPeople, ContractStandardFields, defaultConfidentiality, earlierVersions, findGeneratedChain, invalidPeople, invalidStandardFields, isContractBase, isSameBase, lastGenerated,
  MAX_SIGNERS_PER_SIDE, replaceParties, versionBlock,
} from './contract-generated.util';

const avatar = (key: string, modelType: AvatarInfo['modelType'] = 'person'): AvatarInfo => ({ ...AVATAR_INFO_SHAPE, key, modelType, name2: key });
const muster = avatar('muster', 'org');
const sender = avatar('beispiel', 'org');
const anna = avatar('anna');
const bruno = avatar('bruno');
const people = (over: Partial<ContractPeople> = {}): ContractPeople => ({
  recipient: muster, contact: anna, sender,
  signers: [{ side: 'theirs', person: anna }, { side: 'ours', person: bruno }], ...over,
});
const standard = (over: Partial<ContractStandardFields> = {}): ContractStandardFields => ({
  name: 'Mandat Muster', contractType: 'mandate', contractNumber: '', startDate: '20270101', endDate: '', confidentiality: 'internal', ...over,
});

describe('invalidStandardFields', () => {
  it('accepts a complete contract, also without number and dates', () => {
    expect(invalidStandardFields(standard())).toEqual([]);
    expect(invalidStandardFields(standard({ startDate: '' }))).toEqual([]);
    expect(invalidStandardFields(standard({ endDate: '20270101' }))).toEqual([]);
  });
  it('refuses an end date before the start date', () => {
    expect(invalidStandardFields(standard({ endDate: '20261231' }))).toEqual(['endDate']);
  });
  it('names every field that is not valid', () => {
    expect(invalidStandardFields(standard({ name: ' ' }))).toEqual(['name']);
    expect(invalidStandardFields(standard({ name: 'x'.repeat(100), contractNumber: 'x'.repeat(30) }))).toEqual([]);
    expect(invalidStandardFields(standard({ name: 'x'.repeat(101), contractNumber: 'x'.repeat(31) }))).toEqual(['name', 'contractNumber']);
    expect(invalidStandardFields(standard({ startDate: '20270230', endDate: '2027' }))).toEqual(['startDate', 'endDate']);
    expect(invalidStandardFields({ ...standard(), contractType: 'x', confidentiality: 1 } as never)).toEqual(['contractType', 'confidentiality']);
  });
  it('does not fail on anything that is not a contract', () => {
    const all = ['name', 'contractType', 'contractNumber', 'startDate', 'endDate', 'confidentiality'];
    expect(invalidStandardFields(undefined as never)).toEqual(all);
    expect(invalidStandardFields({ name: { a: 1 }, startDate: 5 } as never)).toEqual(all);
  });
});

describe('invalidPeople', () => {
  it('accepts an organisation with a contact, and a person without one', () => {
    expect(invalidPeople(people())).toEqual([]);
    expect(invalidPeople(people({ recipient: anna, contact: undefined }))).toEqual([]);
  });
  it('wants a contact for an organisation and none for a person', () => {
    expect(invalidPeople(people({ contact: undefined }))).toEqual(['contact']);
    expect(invalidPeople(people({ recipient: anna }))).toEqual(['contact']);
  });
  it('wants signers on both sides', () => {
    expect(invalidPeople(people({ signers: [{ side: 'theirs', person: anna }] }))).toEqual(['signersOurs']);
    expect(invalidPeople(people({ signers: [{ side: 'ours', person: bruno }] }))).toEqual(['signersTheirs']);
  });
  it('wants the right kind of record in every place', () => {
    expect(invalidPeople(people({ recipient: avatar('r', 'resource'), contact: muster, sender: avatar('s', 'resource') }))).toEqual(['recipient', 'contact', 'sender']);
    expect(invalidPeople(people({ signers: [{ side: 'theirs', person: muster }, { side: 'ours', person: bruno }] }))).toEqual(['signersTheirs']);
  });
  it('takes a person as sender', () => {
    expect(invalidPeople(people({ sender: bruno }))).toEqual([]);
  });
  it('refuses the same signer twice on a side, and too many', () => {
    const ours = (keys: string[]) => people({ signers: [{ side: 'theirs', person: anna }, ...keys.map((k) => ({ side: 'ours' as const, person: avatar(k) }))] });
    const keys = Array.from({ length: MAX_SIGNERS_PER_SIDE }, (_, i) => `p${i}`);
    expect(invalidPeople(ours(keys))).toEqual([]);
    expect(invalidPeople(ours([...keys, 'more']))).toEqual(['signersOurs']);
    expect(invalidPeople(ours(['bruno', 'bruno']))).toEqual(['signersOurs']);
  });
  it('does not fail on anything that is not a list of people', () => {
    expect(invalidPeople(undefined as never)).toEqual(['recipient', 'contact', 'sender', 'signersOurs', 'signersTheirs']);
    expect(invalidPeople(people({ signers: [null, { side: 'x', person: anna }] as never }))).toEqual(['signersOurs', 'signersTheirs']);
  });
});

describe('replaceParties', () => {
  const guarantor: ContractParty = { role: 'guarantor', avatar: avatar('guarantor') };
  const current: ContractParty[] = [guarantor, { role: 'counterparty', avatar: muster }, { role: 'internal', avatar: sender }];
  const previous = { recipient: muster, sender } as GeneratedInfo;

  it('replaces an organisation as sender by a person, and back', () => {
    const byPerson = replaceParties(current, previous, people({ sender: bruno }));
    expect(byPerson.filter(({ role }) => role === 'internal')).toEqual([{ role: 'internal', avatar: bruno }]);
    expect(replaceParties(byPerson, { ...previous, sender: bruno }, people())).toEqual(current);
  });
  it('sets sender and recipient of a new contract', () => {
    expect(replaceParties([], undefined, people())).toEqual([{ role: 'internal', avatar: sender }, { role: 'counterparty', avatar: muster }]);
  });
  it('keeps a guarantor and the order when the recipient changes', () => {
    const next = people({ recipient: anna, contact: undefined });
    expect(replaceParties(current, previous, next)).toEqual([guarantor, { role: 'counterparty', avatar: anna }, { role: 'internal', avatar: sender }]);
  });
  it('appends when the previous party was removed by hand', () => {
    expect(replaceParties([guarantor], previous, people()).map((p) => p.role)).toEqual(['guarantor', 'internal', 'counterparty']);
  });
  it('leaves a person who is a party in another role', () => {
    const other: ContractParty[] = [{ role: 'guarantor', avatar: muster }, ...current.slice(1)];
    expect(replaceParties(other, previous, people({ recipient: anna }))[0]).toEqual({ role: 'guarantor', avatar: muster });
  });
  it('does not add a party that is already there', () => {
    expect(replaceParties(current, undefined, people())).toEqual(current);
  });
  it('keeps a party once when the new one was already there', () => {
    const theirs = (a: AvatarInfo): ContractParty => ({ role: 'counterparty', avatar: a });
    const ours = (a: AvatarInfo): ContractParty => ({ role: 'internal', avatar: a });
    expect(replaceParties([theirs(muster), theirs(anna), ours(sender)], previous, people({ recipient: anna })))
      .toEqual([theirs(anna), ours(sender)]);
    const branch = avatar('branch', 'org');
    expect(replaceParties([ours(branch), theirs(muster), ours(sender)], previous, people({ sender: branch })))
      .toEqual([theirs(muster), ours(branch)]);
  });
  it('does not change its input', () => {
    const before = structuredClone(current);
    replaceParties(current, previous, people({ recipient: anna }));
    expect(current).toEqual(before);
  });
});

describe('defaultConfidentiality', () => {
  it('is confidential for loans and mortgages only', () => {
    expect(defaultConfidentiality('loan')).toBe('confidential');
    expect(defaultConfidentiality('mortgage')).toBe('confidential');
    expect(defaultConfidentiality('mandate')).toBe('internal');
  });
});

describe('the chain of the generated file', () => {
  const ref = (docKey: string, over: Partial<ContractDocumentRef> = {}): ContractDocumentRef => ({ docKey, role: 'contract', title: docKey, docState: 'draft', ...over });
  const uploaded = (okey: string, priorVersionKey = ''): ChainDoc => ({ okey, priorVersionKey, version: '1', mimeType: 'application/pdf' });
  const generated = (okey: string, priorVersionKey = ''): ChainDoc => ({ ...uploaded(okey, priorVersionKey), generated: { templateKey: okey } as GeneratedInfo });
  const docs = (...list: ChainDoc[]) => new Map(list.map((doc) => [doc.okey, doc]));
  const keys = (chain: ChainDoc[]) => chain.map((doc) => doc.okey);

  it('is found from its newest file, also when that one was uploaded', () => {
    const chain = findGeneratedChain([ref('annex'), ref('d3')], docs(uploaded('annex'), uploaded('d3', 'd2'), generated('d2', 'd1'), generated('d1')));
    expect(keys(chain)).toEqual(['d3', 'd2', 'd1']);
    expect(lastGenerated(chain)?.okey).toBe('d2');
  });
  it('is empty when no file was generated', () => {
    expect(findGeneratedChain([ref('annex')], docs(uploaded('annex')))).toEqual([]);
    expect(findGeneratedChain([], docs(generated('d1')))).toEqual([]);
    expect(findGeneratedChain(undefined as never, docs())).toEqual([]);
    expect(lastGenerated([])).toBeUndefined();
  });
  it('ends at a file that repeats or is missing', () => {
    expect(findGeneratedChain([ref('a')], docs(uploaded('a', 'b'), uploaded('b', 'a')))).toEqual([]);
    expect(keys(findGeneratedChain([ref('a')], docs(uploaded('a', 'b'), generated('b', 'a'))))).toEqual(['a', 'b']);
    expect(keys(findGeneratedChain([ref('a')], docs(generated('a', 'gone'))))).toEqual(['a']);
  });
  it('takes no new version once it is signed, or while a signature is open', () => {
    const signing = (state: SigningState): ChainDoc => ({ ...generated('d1'), signing: { esignId: 'e', state, startedAt: '', startedBy: '' } });
    expect(versionBlock(ref('d1', { docState: 'signed' }), generated('d1'))).toBe('signed');
    expect(versionBlock(ref('d1'), signing('signed'))).toBe('signed');
    expect(versionBlock(ref('d1'), signing('filed'))).toBe('signed');
    expect(versionBlock(ref('d1'), signing('running'))).toBe('signing');
    for (const state of ['rejected', 'withdrawn', 'failed'] as const) expect(versionBlock(ref('d1'), signing(state))).toBeUndefined();
    expect(versionBlock(ref('d1'), generated('d1'))).toBeUndefined();
    expect(versionBlock(undefined, undefined)).toBeUndefined();
  });
});

describe('collectChainDocs', () => {
  const doc = (okey: string, priorVersionKey = ''): ChainDoc => ({ okey, priorVersionKey, version: '1', mimeType: 'application/pdf' });
  const ref = (docKey: string) => ({ docKey, role: 'contract', title: '', docState: 'draft' }) as ContractDocumentRef;
  const readFrom = (docs: ChainDoc[], asked: string[] = []) => async (key: string) => { asked.push(key); return docs.find((d) => d.okey === key); };

  it('reads the files of the contract and everything they replace, each once', async () => {
    const asked: string[] = [];
    const docs = await collectChainDocs([ref('c'), ref('x')], readFrom([doc('c', 'b'), doc('b', 'a'), doc('a'), doc('x')], asked));
    expect([...docs.keys()].sort()).toEqual(['a', 'b', 'c', 'x']);
    expect(asked.sort()).toEqual(['a', 'b', 'c', 'x']);
  });
  it('leaves out what is missing, and ends in a circle', async () => {
    expect([...(await collectChainDocs([ref('c'), ref('gone')], readFrom([doc('c', 'b'), doc('b', 'c')]))).keys()]).toEqual(['c', 'b']);
    expect((await collectChainDocs([], readFrom([]))).size).toBe(0);
    expect((await collectChainDocs(undefined as never, readFrom([]))).size).toBe(0);
  });
  it('ends at the first earlier file that is not for this user, and asks for nothing behind it', async () => {
    const asked: string[] = [];
    const generated = { templateKey: 't' } as ChainDoc['generated'];
    const docs = await collectChainDocs([ref('c')], readFrom([{ ...doc('c', 'b'), generated }, doc('a')], asked));
    expect(asked).toEqual(['c', 'b']);
    expect(findGeneratedChain([ref('c')], docs).map((d) => d.okey)).toEqual(['c']);
  });
  it('fails when a file could not be read, so that the chain does not look shorter than it is', async () => {
    await expect(collectChainDocs([ref('c')], async () => { throw new Error('offline'); })).rejects.toThrow('offline');
  });
});

describe('earlierVersions', () => {
  const generated = { templateKey: 't' } as GeneratedInfo;
  const doc = (okey: string, over: Partial<ChainDoc> = {}): ChainDoc => ({ okey, priorVersionKey: '', version: '1', mimeType: 'application/pdf', ...over });
  it('lists all but the newest file, with number, date and state', () => {
    expect(earlierVersions([doc('d4', { version: '4' }), doc('d3', { version: '3', date: '20270103' }), doc('d2', { version: '2', generated }), doc('d1', { generated })])).toEqual([
      { docKey: 'd3', version: '3', date: '20270103', state: 'uploaded', mimeType: 'application/pdf' },
      { docKey: 'd2', version: '2', date: '', state: 'draft', mimeType: 'application/pdf' },
      { docKey: 'd1', version: '1', date: '', state: 'draft', mimeType: 'application/pdf' },
    ]);
  });
  describe('of a contract that was sent for signature', () => {
    const run = (state: SigningState, esignId = 'e') => ({ generated, signing: { esignId, state, startedAt: '', startedBy: '' } });
    const states = (chain: ChainDoc[]) => earlierVersions([doc('new'), ...chain]).map(({ state }) => state);
    it('calls only the signed file signed', () => {
      expect(states([doc('s', run('filed')), doc('d2', run('filed')), doc('d1', { generated })])).toEqual(['signed', 'sent', 'draft']);
    });
    it.each(['running', 'signed', 'filed'] as const)('says that the file was sent (%s)', (state) => {
      expect(states([doc('d2', run(state))])).toEqual(['sent']);
      // the file before belongs to another run
      expect(states([doc('d2', run(state)), doc('d1', run('withdrawn', 'other'))])).toEqual(['sent', 'draft']);
    });
  });
  it('counts a file that has no number', () => {
    expect(earlierVersions([doc('b'), doc('a', { version: '' })])[0].version).toBe('1');
  });
  it('is empty for a single file or none', () => {
    expect(earlierVersions([doc('a')])).toEqual([]);
    expect(earlierVersions([])).toEqual([]);
  });
});

describe('what a new version started with', () => {
  const parties = [{ role: 'internal', avatar: sender }, { role: 'guarantor', avatar: bruno }, { role: 'counterparty', avatar: muster }] as ContractParty[];
  const contract = { ...new ContractModel('bkg'), ...standard(), parties, notes: 'x' } as ContractModel;
  const base = contractBaseOf(contract);

  it('is the standard fields and the parties of the document', () => {
    expect(base).toEqual({
      standard: standard(),
      parties: [{ role: 'internal', modelType: 'org', key: 'beispiel' }, { role: 'counterparty', modelType: 'org', key: 'muster' }],
    });
    expect(isContractBase(base)).toBe(true);
  });
  it('gives an old contract the defaults of the model', () => {
    const old = contractBaseOf({ name: 'Alt', startDate: null } as unknown as Partial<ContractModel>);
    expect(old).toEqual({ standard: { name: 'Alt', contractType: 'other', contractNumber: '', startDate: '', endDate: '', confidentiality: 'internal' }, parties: [] });
    expect(isSameBase(old, { name: 'Alt', contractType: 'other', parties: [] })).toBe(true);
  });
  it.each<[string, Partial<ContractModel>]>([
    ['name', { name: 'Neu' }], ['type', { contractType: 'loan' }], ['number', { contractNumber: '7' }], ['start', { startDate: '20270102' }],
    ['end', { endDate: '20271231' }], ['confidentiality', { confidentiality: 'strictlyConfidential' }],
    ['another recipient', { parties: [parties[0], parties[1], { role: 'counterparty', avatar: anna }] }],
    ['a person with the key of the organisation', { parties: [parties[0], { role: 'counterparty', avatar: avatar('muster') }] }],
    ['one more sender', { parties: [...parties, { role: 'internal', avatar: muster }] }],
    ['no recipient', { parties: [parties[0]] }],
  ])('differs from a contract with another %s', (_what, change) => {
    expect(isSameBase(base, { ...contract, ...change })).toBe(false);
  });
  it('does not mind the order, the names or anything else of the contract', () => {
    const renamed = { role: 'counterparty', avatar: { ...muster, name2: 'Muster Holding' } } as ContractParty;
    expect(isSameBase(base, { ...contract, notes: 'y', state: 'active', parties: [renamed, parties[0]] })).toBe(true);
  });
  it('refuses anything of another form', () => {
    const party = { role: 'internal', modelType: 'org', key: 'x' };
    for (const value of [undefined, null, 'x', {}, { standard: base.standard }, { parties: [] }, { standard: { ...base.standard, endDate: 5 }, parties: [] },
      { standard: { name: 'x' }, parties: [] }, { standard: base.standard, parties: {} }, ...[null, 'x', { ...party, role: 'guarantor' }, { ...party, key: 5 }, { role: 'internal', key: 'x' }]
        .map((wrong) => ({ standard: base.standard, parties: [wrong] }))]) {
      expect(isContractBase(value)).toBe(false);
    }
    expect(isContractBase({ standard: base.standard, parties: [party] })).toBe(true);
  });
});
