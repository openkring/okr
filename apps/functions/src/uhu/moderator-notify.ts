// apps/functions/src/uhu/moderator-notify.ts
//
// Who gets a moderation push (spec 1.188): the operator admins (tenant `bka`) and every user with
// `roles.uhuModerator`, each pushed in THEIR OWN tenant (pushToPersons only reaches accounts of the payload's
// tenant). Read from the `users` docs, never from claims. Best effort for the caller: wrap in bestEffort.

import { getFirestore } from 'firebase-admin/firestore';

import { OPERATOR_TENANT_ID, UHU_TENANT } from '@okr/shared-util-core';
import { isOperatorUserData } from '@okr/shared-util-functions';

import { pushToPersons, type PushPayload } from '../srv/push';

export interface UhuModeratorTarget {
  personKey: string;
  tenantId: string;
}

/** The moderators with a linked person, one entry per (person, tenant). */
export async function uhuModeratorTargets(): Promise<UhuModeratorTarget[]> {
  const db = getFirestore();
  const [admins, moderators] = await Promise.all([
    db.collection('users').where('roles.admin', '==', true).get(),
    db.collection('users').where('roles.uhuModerator', '==', true).get(),
  ]);
  const out = new Map<string, UhuModeratorTarget>();
  const add = (personKey: unknown, tenantId: unknown): void => {
    if (typeof personKey !== 'string' || !personKey || typeof tenantId !== 'string' || !tenantId || tenantId === UHU_TENANT) return;
    out.set(`${tenantId}/${personKey}`, { personKey, tenantId });
  };
  for (const doc of admins.docs) {
    const u = doc.data();
    if (isOperatorUserData(u)) add(u['personKey'], OPERATOR_TENANT_ID);
  }
  for (const doc of moderators.docs) {
    const u = doc.data();
    const tenants = u['tenants'];
    add(u['personKey'], Array.isArray(tenants) ? tenants[0] : undefined);
  }
  return [...out.values()];
}

/** Pushes `payload` to every moderator in their own tenant. Returns the number of persons addressed. */
export async function pushToUhuModerators(payload: Omit<PushPayload, 'tenantId'>, context: string): Promise<number> {
  const targets = await uhuModeratorTargets();
  const byTenant = new Map<string, string[]>();
  for (const t of targets) byTenant.set(t.tenantId, [...(byTenant.get(t.tenantId) ?? []), t.personKey]);
  for (const [tenantId, personKeys] of byTenant) {
    await pushToPersons(personKeys, { ...payload, tenantId } as PushPayload, context);
  }
  return targets.length;
}
