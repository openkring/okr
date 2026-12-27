// Reads the error of a callable: its code, and the details that the server added.

export function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code.replace(/^functions\//, '') : '';
}

export function detailsOf(error: unknown): Record<string, unknown> {
  const details = (error as { details?: unknown } | undefined)?.details;
  return typeof details === 'object' && details !== null ? details as Record<string, unknown> : {};
}

export function textsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}
