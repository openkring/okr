import { describe, expect, it } from 'vitest';

import { handoffUrl, readHandoffCode } from './tenant-handoff';

const CODE = 'Ab-_0123456789abcdefghijklmnopqrstuvwxyzABC';

describe('tenant handoff url', () => {
  it('puts the code in the fragment of the handoff page', () => {
    expect(handoffUrl('https://app.kring.ch/', CODE)).toBe(`https://app.kring.ch/auth/handoff#code=${CODE}`);
    expect(handoffUrl('https://scs-app-54aef.web.app', CODE)).toBe(`https://scs-app-54aef.web.app/auth/handoff#code=${CODE}`);
  });

  it('reads the code back', () => {
    expect(readHandoffCode(`#code=${CODE}`)).toBe(CODE);
    expect(readHandoffCode(new URL(handoffUrl('https://x.ch', CODE)).hash)).toBe(CODE);
  });

  it('ignores a missing or malformed code', () => {
    expect(readHandoffCode('')).toBeUndefined();
    expect(readHandoffCode(undefined)).toBeUndefined();
    expect(readHandoffCode('#code=short')).toBeUndefined();
    expect(readHandoffCode('#other=1')).toBeUndefined();
  });
});
