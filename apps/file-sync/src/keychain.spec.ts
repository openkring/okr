import { describe, expect, it } from 'vitest';

import { KEYCHAIN_SERVICE, keychainArgs, keychainDelete, keychainGet, keychainSet, KeychainUnavailableError, type SecurityRunner } from './keychain';

function fakeRunner(result: { stdout?: string; code?: number }) {
  const calls: string[][] = [];
  const run: SecurityRunner = async (args) => {
    calls.push(args);
    if (result.code !== undefined && result.code !== 0) {
      throw Object.assign(new Error('security failed'), { code: result.code });
    }
    return result.stdout ?? '';
  };
  return { run, calls };
}

describe('keychainArgs', () => {
  it('builds the find, add and delete argument arrays', () => {
    expect(KEYCHAIN_SERVICE).toBe('kring-file-sync');
    expect(keychainArgs.get('scs:anna@example.test')).toEqual(['find-generic-password', '-s', 'kring-file-sync', '-a', 'scs:anna@example.test', '-w']);
    expect(keychainArgs.set('scs:anna@example.test', '{"a":"b c"}')).toEqual([
      'add-generic-password', '-U', '-s', 'kring-file-sync', '-a', 'scs:anna@example.test', '-w', '{"a":"b c"}',
    ]);
    expect(keychainArgs.delete('scs:anna@example.test')).toEqual(['delete-generic-password', '-s', 'kring-file-sync', '-a', 'scs:anna@example.test']);
  });

  it('passes a hostile account as one argument, never through a shell', () => {
    expect(keychainArgs.get('scs:a; rm -rf ~')).toContain('scs:a; rm -rf ~');
  });
});

describe('keychainGet / keychainSet / keychainDelete', () => {
  it('returns the secret without the trailing newline', async () => {
    const { run } = fakeRunner({ stdout: '{"x":1}\n' });
    await expect(keychainGet('a', run)).resolves.toBe('{"x":1}');
  });

  it('returns undefined when the item does not exist (exit 44)', async () => {
    const { run } = fakeRunner({ code: 44 });
    await expect(keychainGet('a', run)).resolves.toBeUndefined();
  });

  it('reports any other failure (e.g. a locked keychain, exit 51) as KeychainUnavailableError', async () => {
    const { run } = fakeRunner({ code: 51 });
    const error = await keychainGet('a', run).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KeychainUnavailableError);
    expect((error as KeychainUnavailableError).exitCode).toBe(51);
    expect((error as Error).message).toContain('Schlüsselbund');
  });

  it('sets with -U so a second login replaces the item', async () => {
    const { run, calls } = fakeRunner({});
    await keychainSet('a', 's', run);
    expect(calls[0]).toContain('-U');
  });

  it('deleting a missing item is not an error', async () => {
    const { run } = fakeRunner({ code: 44 });
    await expect(keychainDelete('a', run)).resolves.toBeUndefined();
  });
});
