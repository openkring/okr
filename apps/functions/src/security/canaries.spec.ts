import { beforeEach, describe, expect, it, vi } from 'vitest';

const secret = vi.hoisted(() => ({ value: vi.fn() }));
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: secret.value }) }));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: log }));

import { canariesOf, resetCanaries } from './canaries';

beforeEach(() => {
  resetCanaries();
  secret.value.mockReset();
  log.warn.mockReset();
});

describe('canariesOf', () => {
  it('reads the ids once per instance', () => {
    secret.value.mockReturnValue('{"docs":["d1","d2"],"objects":["o/1.jpg"]}');
    expect([...canariesOf().docs]).toEqual(['d1', 'd2']);
    expect([...canariesOf().objects]).toEqual(['o/1.jpg']);
    expect(secret.value).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['missing', undefined], ['missing', ''], ['missing', '  '],
    ['malformed', 'decoy-77'], ['malformed', 'null'], ['malformed', '["decoy-77"]'], ['malformed', '{}'],
    ['malformed', '{"docs":"decoy-77"}'], ['malformed', '{"docs":["decoy-77",3]}'],
  ])('%s (%j): no canaries, one warning without the content', (code, raw) => {
    secret.value.mockReturnValue(raw);
    expect(canariesOf().docs.size).toBe(0);
    expect(canariesOf().objects.size).toBe(0);
    expect(log.warn.mock.calls).toEqual([[`security canaries: none (${code})`]]);
  });

  it('a secret that cannot be read does not throw', () => {
    secret.value.mockImplementation(() => { throw new Error('decoy-77'); });
    expect(canariesOf().docs.size).toBe(0);
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('decoy-77');
  });
});
