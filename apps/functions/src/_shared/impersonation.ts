/**
 * An admin's impersonation session (`createCustomToken` stamps `impersonatedBy`). Such a session may not
 * add a passkey (it could plant one and keep a permanent login to the member's account), and no vault
 * operation works in it (spec 1.196 §9.1).
 */
export function isImpersonated(token: { impersonatedBy?: unknown } | undefined): boolean {
  return !!token?.impersonatedBy;
}
