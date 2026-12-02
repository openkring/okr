import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { readPassword } from './prompt';

function streams() {
  const input = new PassThrough() as unknown as NodeJS.ReadStream;
  const written: string[] = [];
  const output = { write: (t: string) => !!written.push(t) } as unknown as NodeJS.WriteStream;
  return { input, output, written };
}

describe('readPassword', () => {
  it('returns the first line, shows only the prompt and never echoes the typed text', async () => {
    const { input, output, written } = streams();
    const result = readPassword('Passwort: ', input, output);
    (input as unknown as PassThrough).write('geheim\nzweite Zeile\n');
    expect(await result).toBe('geheim');
    expect(written.join('')).toBe('Passwort: ');
  });

  it('returns an empty string when the input ends without a line', async () => {
    const { input, output } = streams();
    const result = readPassword('Passwort: ', input, output);
    (input as unknown as PassThrough).end();
    expect(await result).toBe('');
  });
});
