import { defineSecret } from 'firebase-functions/params';

/** OAuth client of the Google Cloud project (Drive API, scope drive.file). */
export const gdriveClientId = defineSecret('GDRIVE_CLIENT_ID');
export const gdriveClientSecret = defineSecret('GDRIVE_CLIENT_SECRET');
/** AES-256-GCM key (base64, 32 bytes) that seals the refresh tokens in provider-tokens. Sealing only. */
export const extdocTokenKey = defineSecret('EXTDOC_TOKEN_KEY');
/** HMAC-SHA256 key (base64, 32 bytes) for OAuth state and watch-channel tokens. Signing only. */
export const extdocSigningKey = defineSecret('EXTDOC_SIGNING_KEY');

export const EXTDOC_SECRETS = [gdriveClientId, gdriveClientSecret, extdocTokenKey, extdocSigningKey];
