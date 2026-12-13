import { describe, expect, it } from 'vitest';
import { addFailureCount, failureCodesText } from './push-failures';

// classifySendResults is covered in push.spec.ts (through the push.ts re-export).

describe('addFailureCount', () => {
  it('adds to an existing code and starts a new one', () => {
    const codes: Record<string, number> = { a: 2 };
    addFailureCount(codes, 'a', 3);
    addFailureCount(codes, 'b', 1);
    expect(codes).toEqual({ a: 5, b: 1 });
  });
});

describe('failureCodesText', () => {
  it('is empty when nothing failed', () => {
    expect(failureCodesText({})).toBe('');
  });
  it('renders the counts as JSON with a leading space', () => {
    expect(failureCodesText({ 'messaging/internal-error': 2 })).toBe(' codes={"messaging/internal-error":2}');
  });
});
