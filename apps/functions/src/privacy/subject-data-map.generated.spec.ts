import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AVATAR_INFO_SHAPE, type AvatarInfo } from '@okr/shared-models';
import { FakeFirestore } from '../security/testing/firestore-fake';
import { anonymizePatch } from './erasure-execute';
import { buildPreview } from './erasure-preview';
import { buildBundle, firestoreFetcher } from './gather';
import { resolveDocs, SUBJECT_DATA_MAP } from './subject-data-map';
import type { SubjectCtx } from './types';

/** Spec 1.246: a generated contract file also names people who are no parties of the contract. */

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock('firebase-admin/firestore', async (original) =>
  ({ ...(await original<typeof import('firebase-admin/firestore')>()), getFirestore: () => state.db }));

const row = SUBJECT_DATA_MAP.filter((entry) => entry.collection === 'contract-documents');
const subject = (personKey: string, tenantId = 'bkg'): SubjectCtx =>
  ({ uid: `u-${personKey}`, personKey, parentKey: `person.${personKey}`, tenantId, email: `${personKey}@example.com` });
const avatar = (key: string, name1: string, name2: string, modelType: AvatarInfo['modelType'] = 'person'): AvatarInfo =>
  ({ ...AVATAR_INFO_SHAPE, key, modelType, name1, name2, label: `${name1} ${name2}`, type: 'female', subType: 'x' });
const PSEUDONYM = 'Gelöschtes Mitglied #x';
const ERASED = { key: '', name1: '', name2: PSEUDONYM, label: '', type: '', subType: '', modelType: 'person' };

const GENERATED = {
  templateKey: 't1', templateVersion: 1,
  recipient: avatar('muster', '', 'Muster AG', 'org'), contact: avatar('anna', 'Anna', 'Muster'), sender: avatar('beispiel', '', 'Beispiel GmbH', 'org'),
  signers: [{ side: 'theirs', person: avatar('sigi', 'Sigi', 'Signer') }, { side: 'ours', person: avatar('bruno', 'Bruno', 'Beispiel') }],
  answers: { coach: 'Pia Picked', coachKey: 'pia', deputy: 'Bruno Beispiel', deputyKey: 'bruno', honorar: 1000, hint: 'Frag Pia Picked' },
};
const DOC = {
  tenants: ['bkg'], contractKey: 'c1', title: 'Mandat', index: 'n:Mandat', version: '1', dateOfDocCreation: '20261227',
  fullPath: 'tenant/bkg/contracts/c1/d1-x.pdf', hash: 'h', partyPersonKeys: ['paul'],
};
let store = new FakeFirestore();
const found = async (ctx: SubjectCtx) => (await resolveDocs(row[0], ctx)).map((doc) => doc.id);
const exported = async (ctx: SubjectCtx) => (await buildBundle(ctx, row, firestoreFetcher)).full['contract-documents'] as Record<string, unknown>[];
async function erase(ctx: SubjectCtx) {
  for (const doc of await resolveDocs(row[0], ctx)) {
    await store.doc(`contract-documents/${doc.id}`).update(anonymizePatch(row[0], doc as DocumentSnapshot, ctx, PSEUDONYM, '20261227'));
  }
  const { generated, ...rest } = store.dump('contract-documents/d1') as Record<string, unknown> & { generated: typeof GENERATED };
  return { generated, rest };
}

describe('contract-documents — the people in a generated file', () => {
  beforeEach(() => {
    store = new FakeFirestore();
    state.db = store;
    store.seed('contract-documents/d1', { ...DOC, generated: GENERATED });
    store.seed('contract-documents/foreign', { ...DOC, tenants: ['other'], generated: GENERATED });
    store.seed('contract-documents/old', { ...DOC, partyPersonKeys: ['paul'] });
    store.seed('contract-documents/older', { tenants: ['bkg'] });
  });

  it('finds the contact, a signer and a picked person in the tenant, and the parties as before', async () => {
    for (const key of ['anna', 'sigi', 'bruno', 'pia']) expect(await found(subject(key)), key).toEqual(['d1']);
    expect(await found(subject('anna', 'other'))).toEqual(['foreign']);
    expect(await found(subject('paul'))).toEqual(['d1', 'old']);
    for (const key of ['nobody', '']) expect(await found(subject(key))).toEqual([]);
  });

  describe('who sent it for signature', () => {
    const signing = { esignId: 'e1', state: 'filed', startedAt: '20261227101500', startedBy: 'u-tina' };
    beforeEach(() => { store.seed('contract-documents/d1', { ...DOC, generated: GENERATED, signing }); });

    it('is found, and their export has only the date', async () => {
      expect(await found(subject('tina'))).toEqual(['d1']);
      expect(await found(subject('tina', 'other'))).toEqual([]);
      expect(await exported(subject('tina'))).toEqual([{ okey: 'd1', title: 'Mandat', version: '1', dateOfDocCreation: '20261227', signing: { startedAt: signing.startedAt, startedBy: 'u-tina' } }]);
    });
    it('is not in the export of somebody else', async () => {
      const { startedBy: _uid, ...rest } = signing;
      void _uid;
      expect((await exported(subject('paul')))[0]).toEqual({ okey: 'd1', ...DOC, generated: GENERATED, signing: rest });
      expect((await exported(subject('anna')))[0]).not.toHaveProperty('signing');
    });
    it('is erased with that person only', async () => {
      expect((await erase(subject('anna'))).rest['signing']).toEqual(signing);
      expect((await erase(subject('tina'))).rest).toMatchObject({ partyPersonKeys: ['paul'], signing: { ...signing, startedBy: '' } });
    });
  });

  it('is not found by an organisation with the same key, or by a text', async () => {
    for (const key of ['muster', 'beispiel', 'Pia Picked', '1000']) expect(await found(subject(key)), key).toEqual([]);
  });

  it('exports the whole record to a party, and to others only what is about them', async () => {
    expect(await exported(subject('paul'))).toEqual([{ okey: 'd1', ...DOC, generated: GENERATED }, { okey: 'old', ...DOC }]);
    const about = { okey: 'd1', title: 'Mandat', version: '1', dateOfDocCreation: '20261227' };
    expect(await exported(subject('anna'))).toEqual([{ ...about, generated: { contact: GENERATED.contact } }]);
    expect(await exported(subject('sigi'))).toEqual([{ ...about, generated: { signers: [GENERATED.signers[0]] } }]);
    expect(await exported(subject('pia'))).toEqual([{ ...about, generated: { answers: { coach: 'Pia Picked', coachKey: 'pia' } } }]);
    expect(await exported(subject('bruno')))
      .toEqual([{ ...about, generated: { signers: [GENERATED.signers[1]], answers: { deputy: 'Bruno Beispiel', deputyKey: 'bruno' } } }]);
  });

  it('erases the contact and nobody else', async () => {
    const { generated, rest } = await erase(subject('anna'));
    expect(generated).toEqual({ ...GENERATED, contact: ERASED });
    expect(rest).toEqual({ ...DOC, anonymizedAt: '20261227' });
  });

  it('erases a signer who was also picked in an answer', async () => {
    const { generated } = await erase(subject('bruno'));
    expect(generated).toEqual({
      ...GENERATED, signers: [GENERATED.signers[0], { side: 'ours', person: ERASED }],
      answers: { ...GENERATED.answers, deputy: PSEUDONYM, deputyKey: '' },
    });
  });

  it('exports and erases a person who is the sender', async () => {
    const sender = avatar('sina', 'Sina', 'Sender');
    store.seed('contract-documents/d1', { ...DOC, generated: { ...GENERATED, sender } });
    expect(await exported(subject('sina'))).toMatchObject([{ okey: 'd1', generated: { sender } }]);
    const { generated } = await erase(subject('sina'));
    expect(generated).toEqual({ ...GENERATED, sender: ERASED });
  });

  it('erases a picked person and keeps the text that was typed', async () => {
    const { generated } = await erase(subject('pia'));
    expect(generated).toEqual({ ...GENERATED, answers: { ...GENERATED.answers, coach: PSEUDONYM, coachKey: '' } });
  });

  it('erases the names of a party, but no organisation with the same key', async () => {
    const recipient = avatar('paul', 'Paul', 'Party');
    store.seed('contract-documents/d1', { ...DOC, generated: { ...GENERATED, recipient, contact: avatar('paul', '', 'Paul AG', 'org') } });
    const { generated, rest } = await erase(subject('paul'));
    expect(generated).toMatchObject({ recipient: ERASED, contact: { key: 'paul', name2: 'Paul AG' } });
    expect(rest).toMatchObject({ partyPersonKeys: [] });
    expect(store.dump('contract-documents/old')).toEqual({ ...DOC, partyPersonKeys: [], anonymizedAt: '20261227' });
  });

  it('lists the file in the preview until it is erased, and nowhere afterwards', async () => {
    const preview = async () => (await buildPreview(subject('anna'), row, resolveDocs, 1)).willAnonymize;
    expect(await preview()).toMatchObject([{ collection: 'contract-documents', count: 1 }]);
    await erase(subject('anna'));
    expect(await preview()).toEqual([]);
    expect(await exported(subject('anna'))).toEqual([]);
    expect(await found(subject('sigi'))).toEqual(['d1']);
  });
});
