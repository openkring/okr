/**
 * What may be logged of a caught value: `error.code` when present (Admin SDK errors), else the
 * message, else the stringified value — never the raw object (could carry PII in some SDK error shapes).
 */
export function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String((error as { code: unknown }).code);
  if (error instanceof Error) return error.message;
  return String(error);
}

/** The error's code, else its class name: unlike errorCode never the message, which may carry personal data. */
export function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return error instanceof Error ? error.name : 'unknown';
}
