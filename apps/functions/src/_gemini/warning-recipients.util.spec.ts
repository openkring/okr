import { beforeEach, describe, expect, it, vi } from 'vitest';

const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('firebase-functions/v2', () => ({ logger: { error, warn: vi.fn(), info: vi.fn() } }));

import { collectAddresses, operatorPersonKeys, pageUrlFor } from './warning-recipients.util';

const op = (personKey: unknown, over: Record<string, unknown> = {}) => ({ tenants: ['bka'], roles: { admin: true }, personKey, ...over });

beforeEach(() => vi.clearAllMocks());

describe('operatorPersonKeys', () => {
  it('keeps operator admins with a person, once', () => {
    expect(operatorPersonKeys([op('p1'), op('p2'), op('p1')])).toEqual(['p1', 'p2']);
  });

  it('drops other tenants, non-admins, extra tenants and missing person keys', () => {
    expect(
      operatorPersonKeys([
        op('a', { tenants: ['scs'] }), op('b', { roles: { admin: false } }), op('c', { tenants: ['bka', 'scs'] }),
        op(''), op(undefined), op(5), op('ok'),
      ]),
    ).toEqual(['ok']);
  });
});

describe('collectAddresses', () => {
  it('de-duplicates addresses regardless of case and drops people without one', async () => {
    const emails: Record<string, string> = { p1: 'A@Example.org', p2: 'a@example.org', p3: '' };
    expect(await collectAddresses(['p1', 'p2', 'p3'], async (k) => emails[k])).toEqual(['A@Example.org']);
  });

  it('one failing lookup does not cost the others their mail, and the log has no name or address', async () => {
    const emailFor = vi.fn(async (k: string) => {
      if (k === 'secret-person') throw new Error('read failed for secret-person x@example.org');
      return `${k}@example.org`;
    });
    expect(await collectAddresses(['p1', 'secret-person', 'p3'], emailFor)).toEqual(['p1@example.org', 'p3@example.org']);
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/secret-person|@example/);
  });
});

describe('pageUrlFor', () => {
  it('builds the link from the app domain of bka, apex or app. form', () => {
    expect(pageUrlFor('bkaiser.ch')).toBe('https://app.bkaiser.ch/aoc/gemini');
    expect(pageUrlFor('app.bkaiser.ch')).toBe('https://app.bkaiser.ch/aoc/gemini');
  });

  it('without a domain falls back to the hosting default, never localhost', () => {
    expect(pageUrlFor(undefined)).toMatch(/^https:\/\/bka-app-.*\.web\.app\/aoc\/gemini$/);
  });
});
