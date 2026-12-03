import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Spec 1.188 Task 7: no UHU callable writes `users`. Reading it (the caller gate, a person's club) is fine.
describe('uhu functions never write users', () => {
  const dir = __dirname;
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));

  it('finds the module sources', () => {
    expect(sources).toEqual(expect.arrayContaining(['send-request.ts', 'accept-request.ts', 'thank.ts', 'rate.ts', 'moderate.ts', 'shared.ts']));
  });

  it.each(sources)('%s has no write on the users collection', (file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    const write = /collection\(\s*['"`]users['"`]\s*\)[^;]*?\.(set|update|add|create|delete)\s*\(/s;
    expect(text).not.toMatch(write);
  });
});
