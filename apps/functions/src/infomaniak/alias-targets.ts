// Who a published role/group address forwards to today (spec 1.186 §6). Targets are never stored:
// they are recomputed from the address vault on every sync and compared by hash.
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  AddressCollection, type AvatarInfo, GroupCollection, MailAliasCollection, MembershipCollection, PersonCollection,
  PrivacyUsage, type ResponsibilityModel, mailAliasDocId,
} from '@okr/shared-models';
import { isValidAt } from '@okr/shared-util-core';

/** The avatar whose mailbox the role address forwards to on `today`; undefined when the role is archived or not valid. */
export function currentHolder(r: ResponsibilityModel, today: string): AvatarInfo | undefined {
  if (r.isArchived || !isValidAt(r.validFrom, r.validTo, today)) return undefined;
  if (r.delegateAvatar && isValidAt(r.delegateValidFrom, r.delegateValidTo, today)) return r.delegateAvatar;
  return r.responsibleAvatar;
}

export interface TargetReader {
  favouriteEmail(personKey: string): Promise<string | undefined>;
  groupMembers(groupKey: string, tenantId: string): Promise<{ personKey: string; usageEmail?: PrivacyUsage }[]>;
  /** The group's own managed alias address, only while it is active or unconfirmed. */
  groupAlias(groupKey: string): Promise<string | undefined>;
}

const normalise = (emails: (string | undefined)[]): string[] =>
  [...new Set(emails.filter((e): e is string => !!e && e.trim() !== '').map((e) => e.trim().toLowerCase()))].sort();

export async function resolveTargets(reader: TargetReader, holder: AvatarInfo | undefined, tenantId: string): Promise<string[]> {
  if (!holder) return [];
  if (holder.modelType === 'group') {
    const alias = await reader.groupAlias(holder.key);
    if (alias) return normalise([alias]);
    const members = await reader.groupMembers(holder.key, tenantId);
    const visible = members.filter((m) => (m.usageEmail ?? PrivacyUsage.Restricted) !== PrivacyUsage.Protected);
    return normalise(await Promise.all(visible.map((m) => reader.favouriteEmail(m.personKey))));
  }
  return normalise([await reader.favouriteEmail(holder.key)]);
}

export function targetsHash(targets: string[]): string {
  const list = targets.map((t) => t.toLowerCase()).sort();
  return createHash('sha256').update(list.join('\n')).digest('hex');
}

export function firestoreTargetReader(db: Firestore): TargetReader {
  return {
    async favouriteEmail(personKey) {
      const snap = await db.collection(AddressCollection)
        .where('parentKey', '==', `person.${personKey}`)
        .where('addressChannel', '==', 'email')
        .where('isFavorite', '==', true)
        .where('isArchived', '==', false)
        .limit(1)
        .get();
      const email = snap.docs[0]?.data()['email'];
      return typeof email === 'string' && email !== '' ? email : undefined;
    },

    async groupMembers(groupKey, tenantId) {
      const snap = await db.collection(MembershipCollection)
        .where('tenants', 'array-contains-any', [tenantId])
        .where('isArchived', '==', false)
        .where('memberModelType', '==', 'person')
        .where('orgKey', '==', groupKey)
        .where('orgModelType', '==', 'group')
        .orderBy('memberName2', 'asc')
        .get();
      const keys = [...new Set(snap.docs.map((d) => d.data()['memberKey']).filter((k): k is string => typeof k === 'string' && k !== '' && !k.includes('/')))];
      const refs = keys.map((k) => db.collection(PersonCollection).doc(k));
      const persons = refs.length > 0 ? await db.getAll(...refs) : [];
      const usage = new Map(persons.map((p) => [p.id, p.data()?.['usageEmail'] as PrivacyUsage | undefined]));
      return keys.map((personKey) => ({ personKey, usageEmail: usage.get(personKey) }));
    },

    async groupAlias(groupKey) {
      const group = (await db.collection(GroupCollection).doc(groupKey).get()).data();
      if (!group || group['hasManagedAlias'] !== true) return undefined;
      const row = (await db.collection(MailAliasCollection).doc(mailAliasDocId(`group.${groupKey}`)).get()).data();
      if (row?.['state'] !== 'active' && row?.['state'] !== 'unconfirmed') return undefined;
      const email = group['email'];
      return typeof email === 'string' && email !== '' ? email : undefined;
    },
  };
}
