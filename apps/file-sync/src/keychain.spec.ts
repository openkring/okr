import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  decodeSecret, encodeSecret, KEYCHAIN_SERVICE, keychainArgs, keychainDelete, keychainGet, keychainSet, keychainSetLine, KeychainUnavailableError,
  MAX_INTERACTIVE_LINE_BYTES, quoteInteractive, type SecurityRunner,
} from './keychain';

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
    expect(keychainArgs.set()).toEqual(['-i']);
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


  it('deleting a missing item is not an error', async () => {
    const { run } = fakeRunner({ code: 44 });
    await expect(keychainDelete('a', run)).resolves.toBeUndefined();
  });
});

/** Splits a `security -i` line the way its tokenizer does: double quotes group, a backslash takes the next character. */
function tokenize(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') word = (word ?? '') + line[++i];
    else if (c === '"') { quoted = !quoted; word = word ?? ''; }
    else if (!quoted && (c === ' ' || c === '\n')) { if (word !== undefined) words.push(word); word = undefined; }
    else word = (word ?? '') + c;
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** A Keychain in memory behind `security`: `-i` lines are parsed like the real tool parses them. */
function fakeKeychain(opts: { corrupt?: boolean } = {}) {
  const items = new Map<string, string>();
  const calls: { args: string[]; input?: string }[] = [];
  const run: SecurityRunner = async (args, input) => {
    calls.push({ args, input });
    const at = (w: string[], flag: string) => w[w.indexOf(flag) + 1];
    if (args[0] === '-i') {
      const w = tokenize(input ?? '');
      items.set(at(w, '-a'), opts.corrupt ? at(w, '-w').slice(0, 10) : at(w, '-w'));
      return '';
    }
    const account = at(args, '-a');
    if (args[0] === 'delete-generic-password') {
      if (!items.delete(account)) throw Object.assign(new Error('x'), { code: 44 });
      return '';
    }
    const value = items.get(account);
    if (value === undefined) throw Object.assign(new Error('x'), { code: 44 });
    return `${value}\n`;
  };
  return { run, calls, items };
}

describe('the secret stays out of the process arguments', () => {
  const secret = JSON.stringify({ user: { displayName: 'Anna Müller-\\"Öz"', refreshToken: 'r'.repeat(300), note: "it's \\ fine" } });

  it('runs `security -i` and sends the secret only on stdin, encoded', async () => {
    const { run, calls } = fakeKeychain();
    await keychainSet('scs:anna@example.test', secret, run);
    const add = calls[0];
    expect(add.args).toEqual(['-i']);
    for (const c of calls) expect(c.args.join(' ')).not.toContain('r'.repeat(300));
    expect(add.input).toMatch(/^add-generic-password -U -s "kring-file-sync" -a "scs:anna@example.test" -w "z1:[A-Za-z0-9+/=]+"\n$/);
  });

  it('reads back exactly what was stored, umlauts, quotes and backslashes included', async () => {
    const { run } = fakeKeychain();
    await keychainSet('scs:anna@example.test', secret, run);
    await expect(keychainGet('scs:anna@example.test', run)).resolves.toBe(secret);
  });

  it('a damaged item reads as not signed in', async () => {
    const run: SecurityRunner = async () => 'z1:!!not-base64-deflate!!\n';
    await expect(keychainGet('a', run)).resolves.toBeUndefined();
  });

  it('a plain value stored before the encoding is returned as it is', async () => {
    expect(decodeSecret('{"a":1}')).toBe('{"a":1}');
    expect(decodeSecret(encodeSecret('{"a":"ü"}'))).toBe('{"a":"ü"}');
  });

  it('refuses a line over the 4096-byte limit before running security', async () => {
    const { run, calls } = fakeKeychain();
    const random = randomBytes(3500).toString('base64'); // incompressible
    const error = await keychainSet('a', random, run).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(KeychainUnavailableError);
    expect((error as Error).message).toContain('zu gross');
    expect(calls).toEqual([]);
    expect(MAX_INTERACTIVE_LINE_BYTES).toBe(4096);
  });

  it('removes an item that does not read back intact and reports the Keychain as unavailable', async () => {
    const { run, items } = fakeKeychain({ corrupt: true });
    await expect(keychainSet('a', secret, run)).rejects.toBeInstanceOf(KeychainUnavailableError);
    expect(items.has('a')).toBe(false);
  });
});

describe('quoteInteractive', () => {
  it('escapes backslashes and double quotes inside double quotes', () => {
    expect(quoteInteractive('a b')).toBe('"a b"');
    expect(quoteInteractive('say "hi"')).toBe('"say \\"hi\\""');
    expect(quoteInteractive('x\\y')).toBe('"x\\\\y"');
    expect(quoteInteractive("it's")).toBe('"it\'s"');
    expect(tokenize(`cmd ${quoteInteractive('a "b" \\ c')}`)).toEqual(['cmd', 'a "b" \\ c']);
  });

  it('refuses a line break or NUL, which would end the command early', () => {
    expect(() => quoteInteractive('a\nb')).toThrow();
    expect(() => quoteInteractive('a\rb')).toThrow();
    expect(() => quoteInteractive('a\0b')).toThrow();
  });

  it('the account cannot inject a second command', () => {
    expect(() => keychainSetLine('a\ndelete-generic-password -s x', 'z1:AA==')).toThrow();
  });
});
