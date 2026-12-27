import { defineSecret } from 'firebase-functions/params';

import { gdriveClientId, gdriveClientSecret } from '../../external-doc/secrets';

/** AES-256-GCM key (base64, 32 bytes) that seals the calendar refresh tokens in provider-tokens. Sealing only. */
export const calsyncTokenKey = defineSecret('CALSYNC_TOKEN_KEY');
/** HMAC-SHA256 key (base64, 32 bytes) for the OAuth state. Its own key, so an externalDoc state cannot be replayed here. */
export const calsyncSigningKey = defineSecret('CALSYNC_SIGNING_KEY');

/** The OAuth client is the Drive one. */
export const CALSYNC_SECRETS = [gdriveClientId, gdriveClientSecret, calsyncTokenKey, calsyncSigningKey];
