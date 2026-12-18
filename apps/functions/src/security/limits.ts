// Limits shared by the security hooks (spec 1.228 Plan C).

/** the longest id, key or uid a security activity stores (longer ones are cut) */
export const MAX_ID = 128;
/** the security-counters docs (`activity_`, `exportRows_`, `mailRecipients_`, `callDenied_`) expire this long after their last write (TTL on `expireAt`) */
export const COUNTER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * securityAudit waits at most this long for one message. Longer than the 2 s of the hooks: nobody waits for it, it
 * mostly starts cold, and work left over after the answer gets no CPU, so a short cut would lose the alarm.
 */
export const AUDIT_BUDGET_MS = 30_000;
/** how long securityAudit waits for the deploy window doc: it decides whether a finding may lock */
export const AUDIT_WINDOW_READ_MS = 10_000;
/** the end of AUDIT_BUDGET_MS kept free to mark an activity whose event could not be raised */
export const AUDIT_MARK_RESERVE_MS = 3000;
