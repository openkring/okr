/** The error's own code; of a DOMException (a timed-out or aborted fetch) the name, its code is a bare number. */
function ownCode(error: unknown): string | undefined {
  if (error instanceof DOMException) return error.name;
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined;
}

/**
 * What may be logged of a caught value: `error.code` when present (Admin SDK errors), else the
 * message, else the stringified value — never the raw object (could carry PII in some SDK error shapes).
 */
export function errorCode(error: unknown): string {
  return ownCode(error) ?? (error instanceof Error ? error.message : String(error));
}

/** The error's code, else its class name: unlike errorCode never the message, which may carry personal data. */
export function safeErrorCode(error: unknown): string {
  return ownCode(error) ?? (error instanceof Error ? error.name : 'unknown');
}
