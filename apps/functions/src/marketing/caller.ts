// apps/functions/src/marketing/caller.ts
//
// Who may run the marketing agent on a prospect (spec 1.192 §6.1 steps 1–2): an admin of the
// prospect's tenant; `draftNewsletter` (no prospect) needs the admin part only (`loadAdminCaller`).
// Roles come from `users/{uid}.roles` — never from auth claims, which are not minted (the gateway's
// `ctx.isAdmin` would always be false).

import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { ProspectCollection, type AvatarInfo, type ProspectModel } from '@okr/shared-models';
import { isAgentAllowed } from '@okr/business-prospect-util';

/** An admin of a tenant, as the ops without a prospect (`draftNewsletter`) need it. */
export interface AdminCaller {
  uid: string;
  tenantId: string;
  /** The caller as activity author. */
  author: AvatarInfo;
}

export interface AgentCaller extends AdminCaller {
  prospect: ProspectModel;
}

export interface CallerDeps {
  readUser: (uid: string) => Promise<Record<string, unknown> | undefined>;
  readProspect: (prospectKey: string) => Promise<ProspectModel | undefined>;
}

export const realCallerDeps: CallerDeps = {
  readUser: async (uid) => (await getFirestore().collection('users').doc(uid).get()).data(),
  readProspect: async (key) => {
    const snap = await getFirestore().collection(ProspectCollection).doc(key).get();
    return snap.exists ? ({ ...(snap.data() as ProspectModel), okey: snap.id } as ProspectModel) : undefined;
  },
};

const KEY = /^[A-Za-z0-9_-]{1,128}$/;

/** The signed-in caller, if an admin of their tenant (`users/{uid}`: first tenant, `roles.admin`). */
export async function loadAdminCaller(
  request: CallableRequest<unknown>, deps: Pick<CallerDeps, 'readUser'> = realCallerDeps,
): Promise<AdminCaller> {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Bitte melde dich an.');
  const user = await deps.readUser(uid);
  const tenants = Array.isArray(user?.['tenants']) ? (user['tenants'] as unknown[]).filter((t): t is string => typeof t === 'string' && t !== '') : [];
  const roles = (user?.['roles'] && typeof user['roles'] === 'object' ? user['roles'] : {}) as Record<string, unknown>;
  const tenantId = tenants[0];
  if (!user || !tenantId || roles['admin'] !== true) throw new HttpsError('permission-denied', 'Nur für Admins.');

  const firstName = typeof user['firstName'] === 'string' ? user['firstName'] : '';
  const lastName = typeof user['lastName'] === 'string' ? user['lastName'] : '';
  const author: AvatarInfo = {
    key: typeof user['personKey'] === 'string' ? user['personKey'] : '',
    name1: firstName,
    name2: lastName,
    modelType: 'person',
    type: '',
    subType: '',
    label: `${firstName} ${lastName}`.trim(),
  };
  return { uid, tenantId, author };
}

export async function loadAgentCaller(
  request: CallableRequest<unknown>, prospectKey: unknown, deps: CallerDeps = realCallerDeps,
): Promise<AgentCaller> {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated', 'Bitte melde dich an.');
  if (typeof prospectKey !== 'string' || !KEY.test(prospectKey)) throw new HttpsError('invalid-argument', 'prospectKey is required');
  const admin = await loadAdminCaller(request, deps);

  const prospect = await deps.readProspect(prospectKey);
  // a missing prospect and one of another tenant read the same, so the op reveals nothing
  if (!prospect || !Array.isArray(prospect.tenants) || !prospect.tenants.includes(admin.tenantId)) {
    throw new HttpsError('permission-denied', 'Nur für Admins.');
  }
  if (!isAgentAllowed(prospect)) {
    throw new HttpsError('failed-precondition', 'Dieser Kontakt ist zurückgezogen oder archiviert.');
  }
  return { ...admin, prospect };
}
