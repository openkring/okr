// Limits shared by the security hooks (spec 1.228 Plan C).

/** the longest id, key or uid a security activity stores (longer ones are cut) */
export const MAX_ID = 128;
/** the security-counters docs (`activity_`, `exportRows_`, `mailRecipients_`, `callDenied_`) expire this long after their last write (TTL on `expireAt`) */
export const COUNTER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
