import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_CALLABLES, MATRIX_ADMIN_EXCLUDED } from './admin-callables';

// Read as text: importing main.ts would load every function.
const SRC = join(__dirname, '..');
const mainTs = readFileSync(join(SRC, 'main.ts'), 'utf8');

/** The names main.ts exports (`export const x =` and `export { a, b } from`). */
const mainExports = (): Set<string> => {
  const names = new Set<string>();
  for (const m of mainTs.matchAll(/^export const (\w+)\s*=/gm)) names.add(m[1]);
  for (const m of mainTs.matchAll(/^export \{([^}]+)\} from/gm)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop();
      if (name) names.add(name);
    }
  }
  return names;
};

const sourceFiles = (): string[] =>
  (readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && !f.includes('node_modules'));

/** The op names of the router `name`, read from its op table (`makeOpRouter('name', OPTIONS, OPS)`). */
const opsOf = (name: string): string[] => {
  for (const f of sourceFiles()) {
    const text = readFileSync(join(SRC, f), 'utf8');
    const call = new RegExp(`makeOpRouter\\(\\s*'${name}'\\s*,\\s*\\w+\\s*,\\s*(\\w+)\\s*\\)`).exec(text);
    if (!call) continue;
    const table = new RegExp(`export const ${call[1]}[^=]*=\\s*\\{([\\s\\S]*?)\\n\\};`).exec(text);
    if (!table) throw new Error(`op table ${call[1]} of ${name} not found in ${f}`);
    return [...table[1].matchAll(/^\s*(\w+)\s*:/gm)].map((m) => m[1]);
  }
  return [];
};

describe('ADMIN_CALLABLES', () => {
  it('names only exports of main.ts or ops of an exported router', () => {
    const exports = mainExports();
    const ops = new Map<string, string[]>();
    const unknown = [...ADMIN_CALLABLES].filter((label) => {
      const [fn, op, rest] = label.split(':');
      if (rest !== undefined || !exports.has(fn)) return true;
      if (op === undefined) return false;
      if (!ops.has(fn)) ops.set(fn, opsOf(fn));
      return !ops.get(fn)?.includes(op);
    });
    expect(unknown).toEqual([]);
  });

  it('holds the critical auth admin ops and callables', () => {
    for (const label of ['authAdmin:setPassword', 'authAdmin:createCustomToken', 'authAdmin:setUserRoles', 'setPassword', 'createCustomToken', 'matrixAdmin:deleteMatrixRoom', 'handleSecurityEvent', 'setSecurityLock', 'exportSecurityReport',
      'deleteMatrixRoom', 'swapLoginEmail', 'setLoginId']) {
      expect(ADMIN_CALLABLES.has(label)).toBe(true);
    }
  });

  it('holds every authAdmin op', () => {
    const ops = opsOf('authAdmin');
    expect(ops.length).toBeGreaterThan(0);
    expect(ops.filter((op) => !ADMIN_CALLABLES.has(`authAdmin:${op}`))).toEqual([]);
  });

  it('lists or excludes (with a reason) every matrixAdmin op and its stand-alone alias in main.ts', () => {
    const ops = opsOf('matrixAdmin');
    const exports = mainExports();
    expect(ops.length).toBeGreaterThan(0);
    for (const op of Object.keys(MATRIX_ADMIN_EXCLUDED)) {
      expect(ops).toContain(op);
      expect(MATRIX_ADMIN_EXCLUDED[op].length).toBeGreaterThan(0);
    }
    const undecided = ops.filter((op) => {
      if (op in MATRIX_ADMIN_EXCLUDED) return ADMIN_CALLABLES.has(`matrixAdmin:${op}`) || ADMIN_CALLABLES.has(op);
      return !ADMIN_CALLABLES.has(`matrixAdmin:${op}`) || (exports.has(op) && !ADMIN_CALLABLES.has(op));
    });
    expect(undecided).toEqual([]);
  });

  it('leaves out the member callables and the matrix ops a group admin may call', () => {
    for (const label of ['listMyLoginTenants', 'sendEmail', 'matrixAdmin:auditGroupRoomMembers', 'matrixAdmin:syncRoomPostPolicy', 'auditGroupRoomMembers', 'syncRoomPostPolicy']) {
      expect(ADMIN_CALLABLES.has(label)).toBe(false);
    }
  });
});
