import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Spec 1.188 Task 7: no UHU callable writes `users`, except setUhuModerator (Q4, operator-only; see the second
// describe). Reading it (the caller gate, a person's club) is fine. A batched write goes through `batch.update`, which
// this guard does not match, so the second describe pins moderators.ts to the one field.
describe('uhu functions never write users', () => {
  const dir = __dirname;
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));

  it('finds the module sources', () => {
    expect(sources).toEqual(expect.arrayContaining(['send-request.ts', 'accept-request.ts', 'thank.ts', 'rate.ts', 'moderate.ts', 'shared.ts', 'library.ts']));
  });

  it.each(sources)('%s has no write on the users collection', (file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    const write = /collection\(\s*['"`]users['"`]\s*\)[^;]*?\.(set|update|add|create|delete)\s*\(/s;
    expect(text).not.toMatch(write);
  });
});

// Spec 1.188 §19 anti-goals: no UHU function writes users, roles, invitations, persons, memberships, groups or a
// club's app-config, and none sets custom claims. UHU writes only its own collections and the DM it opens.
describe('uhu functions stay inside their own collections', () => {
  const dir = __dirname;
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'));
  const FOREIGN = ['users', 'persons', 'invitations', 'memberships', 'groups', 'app-config', 'orgs'];

  it.each(sources)('%s writes no foreign collection', (file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const name of FOREIGN) {
      const write = new RegExp(`collection\\(\\s*['"\`]${name}['"\`]\\s*\\)[^;]*?\\.(set|update|add|create|delete)\\s*\\(`, 's');
      expect(text, `${file} writes ${name}`).not.toMatch(write);
    }
  });

  it.each(sources)('%s sets no claims and writes no roles', (file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    expect(text).not.toMatch(/setCustomUserClaims|updateUser\s*\(/);
    // the one exception (Q4): setUhuModerator, the operator-only writer of `roles.uhuModerator` — and of nothing else
    const stripped = file === 'moderators.ts' ? text.replace(/'roles\.uhuModerator'\s*:/g, '') : text;
    expect(stripped).not.toMatch(/['"`]roles(\.[a-zA-Z]+)?['"`]\s*:/);
  });

  it('moderators.ts writes only roles.uhuModerator on users', () => {
    const text = readFileSync(join(dir, 'moderators.ts'), 'utf8');
    // only write contexts (`'roles.X':`) count; a read such as `.where('roles.uhuModerator', ...)` is fine
    expect(text.match(/['"`]roles\.[a-zA-Z]+['"`]\s*:/g)).toEqual(["'roles.uhuModerator':"]);
    // no write of the whole roles map or of a nested roles object either
    expect(text).not.toMatch(/['"`]?roles['"`]?\s*:\s*\{/);
  });
});
