import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : tsFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('Gemini wrapper', () => {
  it('only _gemini/client.ts creates a GoogleGenAI client', () => {
    const offenders = tsFiles(SRC)
      .filter((file) => !file.endsWith('only-wrapper.spec.ts'))
      .filter((file) => /new\s+GoogleGenAI\b/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file));
    expect(offenders).toEqual(['_gemini/client.ts']);
  });
});
