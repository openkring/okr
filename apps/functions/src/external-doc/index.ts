// External office integration (Google Drive), the client-facing functions. The Drive webhook is the `gdrive`
// client of the shared `webhooks` receiver (_webhooks/clients.ts); the half-hourly job is in _schedules.
export { externalDoc } from './external-doc-callable';
export { externalDocOauth } from './external-doc-oauth';
