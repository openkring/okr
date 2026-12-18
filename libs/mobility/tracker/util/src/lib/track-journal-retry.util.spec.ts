import { describe, expect, it } from 'vitest';
import { outboxRetryDue } from './track-journal-retry.util';

describe('outboxRetryDue', () => {
  it('is false when nothing waits', () => expect(outboxRetryDue(0, false)).toBe(false));
  it('is false while a delivery runs', () => expect(outboxRetryDue(1, true)).toBe(false));
  it('is true when something waits and nothing runs', () => expect(outboxRetryDue(1, false)).toBe(true));
});
