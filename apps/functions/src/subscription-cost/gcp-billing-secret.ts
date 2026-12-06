import { defineSecret } from 'firebase-functions/params';

/**
 * Allowlist `<tenantId>:<billingAccountId>:<contractKey>,...`: which subscription contract may sync which Google Cloud
 * billing account, for which tenant (spec 1.198 §6.1). The contract key pins ownership, since `tenants[]` can be shaped by
 * another tenant's admin.
 * Not a credential, but the core repo is public, so the account ids live in Secret Manager, not in code.
 */
export const gcpBillingAccounts = defineSecret('GCP_BILLING_ACCOUNTS');
