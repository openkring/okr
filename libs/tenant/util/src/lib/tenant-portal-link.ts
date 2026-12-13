import { PORTAL_HOST } from '@okr/shared-constants';

/**
 * The tenant's link into the iOS portal (spec 1.179 §6.2): opens the portal at the tenant's login, without the
 * portal the App Store page; on Android or a desktop the tenant's own app. Handed out in welcome mails, on the
 * website and as a QR code on posters. '' for a missing or malformed tenant id.
 */
export function portalTenantLink(tenantId: string | undefined): string {
  const id = (tenantId ?? '').trim();
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(id) ? `https://${PORTAL_HOST}/t/${id}` : '';
}
