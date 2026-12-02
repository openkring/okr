import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createLogger, logPath } from './log';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'file-sync-log-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('logger', () => {
  it('defaults to ~/Library/Logs/Kring/file-sync.log', () => {
    expect(logPath('/Users/x')).toBe('/Users/x/Library/Logs/Kring/file-sync.log');
  });

  it('writes one line per call with time and tenant, creating the directory', () => {
    const file = path.join(dir, 'Logs/Kring/file-sync.log');
    const log = createLogger({ file, now: () => new Date('2026-12-02T10:00:00Z') });
    log.line('scs', 'download Vorstand/A.txt');
    log.line('scs', 'two\nlines\r\nin one');
    expect(readFileSync(file, 'utf8')).toBe('2026-12-02T10:00:00.000Z [scs] download Vorstand/A.txt\n2026-12-02T10:00:00.000Z [scs] two lines in one\n');
  });

  it('rotates at the size limit: the old file becomes .1, the new one starts empty', () => {
    const file = path.join(dir, 'file-sync.log');
    const log = createLogger({ file, maxBytes: 100 });
    for (let i = 0; i < 6; i++) log.line('scs', `entry ${i} ${'x'.repeat(20)}`);
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(statSync(file).size).toBeLessThan(200);
    expect(readFileSync(`${file}.1`, 'utf8')).toMatch(/entry \d/);
    expect(readFileSync(file, 'utf8')).toContain('entry 5');
  });

  it('never throws when the file cannot be written', () => {
    expect(() => createLogger({ file: '/dev/null/x/y.log' }).line('scs', 'x')).not.toThrow();
  });
});
