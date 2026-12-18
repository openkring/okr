// The auth callables' side of the admin-action log (spec 1.228 §4.7): who calls from where, and the
// two call sites — after a success (`logAdminAction`) and on a refused admin authorization
// (`checkAdminLogged`). Neither ever changes the handler's answer or masks its HttpsError.
import { logger } from 'firebase-functions/v2';
import { checkAdminRole } from '@okr/shared-util-functions';
import { safeErrorCode } from '../_shared/error-code';
import { recordAdminAction } from '../security/admin-action';
import type { AdminActionInput } from '../security/admin-action';
import { impersonatorOf, originOf } from '../security/server-export';
import type { ExportRequest } from '../security/server-export';

/** The parts of a CallableRequest the admin-action log reads. */
export interface AdminRequest {
  auth?: { uid: string; token?: object };
  rawRequest?: ExportRequest;
  data?: unknown;
}

/** What the handler knows about the action; the caller's uid, IP, user agent and impersonator come from the request. */
export type AdminActionFields = Omit<AdminActionInput, 'byUid' | 'ip' | 'userAgent' | 'impersonatedBy' | 'tenantId'> & { tenantId?: string };

/** Records an admin action of the request's caller (recordAdminAction). Never throws. */
export async function logAdminAction(request: AdminRequest, fields: AdminActionFields): Promise<void> {
  try {
    const byUid = request.auth?.uid ?? '';
    if (!byUid) return;
    const impersonatedBy = impersonatorOf(request.auth?.token);
    await recordAdminAction({
      ...fields,
      tenantId: fields.tenantId ?? '',
      byUid,
      ...originOf(request.rawRequest),
      ...(impersonatedBy ? { impersonatedBy } : {}),
    });
  } catch (error) {
    logger.warn(`logAdminAction: ${fields.functionName} not logged (${safeErrorCode(error)})`);
  }
}

/** The target uid a request names in `data[field]`, or ''. */
export function requestTargetOf(request: AdminRequest, field = 'uid'): string {
  const v = (request.data as Record<string, unknown> | undefined)?.[field];
  return typeof v === 'string' ? v : '';
}

/**
 * Runs the handler's authorization (`checkAdminRole` by default). A `permission-denied` refusal of a signed-in
 * caller is recorded as a denied admin action before it is thrown again, unchanged.
 */
export async function checkAdminLogged(
  request: AdminRequest,
  fields: Pick<AdminActionFields, 'action' | 'functionName'> & { targetUid?: string },
  check: () => Promise<void> = () => checkAdminRole(request as never, fields.functionName),
): Promise<void> {
  try {
    await check();
  } catch (error) {
    if ((error as { code?: unknown } | undefined)?.code === 'permission-denied' && request.auth?.uid) {
      await logAdminAction(request, { ...fields, targetUid: fields.targetUid ?? requestTargetOf(request), denied: true });
    }
    throw error;
  }
}
