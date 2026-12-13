// apps/functions/src/srv/push-failures.ts
//
// What a failed FCM send says about its token: count the failures per error code (the log line)
// and pick the tokens that are dead for good (deleted from `users/{uid}/fcmTokens`). Shared by every
// `sendEach` caller — `pushToPersons`, the video-call ring, the iOS badge-only push. No imports, so
// a sender pulls in nothing else.

/**
 * FCM error codes that mean THIS TOKEN will never work again (firebase-admin
 * `MessagingClientErrorCode`, FCM v1 `UNREGISTERED` / token-shaped `INVALID_ARGUMENT`).
 * Deliberately NOT here: `mismatched-credential` and `third-party-auth-error` (a project / APNs /
 * web-push credential problem — pruning would wipe every healthy device), and the transient
 * `message-rate-exceeded`, `server-unavailable`, `internal-error`.
 */
const DEAD_TOKEN_CODES: readonly string[] = [
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
];

/**
 * `invalid-argument` is FCM v1's answer to a malformed token, but ALSO to a malformed message.
 * Every message of one send shares the same data map, so when at least one of them succeeded the
 * message is fine and the argument at fault is the token; when none succeeded it may be the
 * payload, and pruning would delete every device of every recipient.
 */
const INVALID_ARGUMENT = 'messaging/invalid-argument';

/** One `sendEach` result, reduced to what the classification reads. */
export interface SendResultLike {
  success: boolean;
  error?: { code?: string };
}

/**
 * Per-code failure counts of one `sendEach` response, and the indexes (into that response) of the
 * tokens to delete. Pure, so the pruning rule is testable without Firebase.
 */
export function classifySendResults(results: readonly SendResultLike[]): { codes: Record<string, number>; prune: number[] } {
  const codes: Record<string, number> = {};
  const prune: number[] = [];
  const anySuccess = results.some((result) => result.success);
  results.forEach((result, index) => {
    if (result.success) return;
    const code = result.error?.code ?? 'unknown';
    addFailureCount(codes, code, 1);
    if (DEAD_TOKEN_CODES.includes(code) || (code === INVALID_ARGUMENT && anySuccess)) prune.push(index);
  });
  return { codes, prune };
}

export function addFailureCount(counts: Record<string, number>, code: string, count: number): void {
  counts[code] = (counts[code] ?? 0) + count;
}

/** ` codes={"messaging/…":n,…}` for a send log line, '' when nothing failed. Codes only, never tokens. */
export function failureCodesText(codes: Record<string, number>): string {
  return Object.keys(codes).length > 0 ? ` codes=${JSON.stringify(codes)}` : '';
}
