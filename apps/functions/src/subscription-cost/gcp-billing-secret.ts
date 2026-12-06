import { defineSecret } from 'firebase-functions/params';

/**
 * Allowlist `<tenantId>:<billingAccountId>,...` of the Google Cloud billing accounts a tenant may sync (spec 1.198 §6.1).
 * Not a credential, but the core repo is public, so the account ids live in Secret Manager, not in code.
 */
export const gcpBillingAccounts = defineSecret('GCP_BILLING_ACCOUNTS');
