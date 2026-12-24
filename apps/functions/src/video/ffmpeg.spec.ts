import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runFfmpegToFile } from './ffmpeg';

/** `sh` stands in for ffmpeg: only the exit code and the file left behind matter here. */
describe('runFfmpegToFile', () => {
  let dir: string;
  let output: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ffmpeg-spec-'));
    output = path.join(dir, 'out.jpg');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const run = (script: string) => runFfmpegToFile('/bin/sh', ['-c', script, 'sh', output], output);

  it('resolves when the output was written', async () => {
    await expect(run('printf x > "$1"')).resolves.toBeUndefined();
  });

  it('rejects when ffmpeg exits 0 without writing a file (seek past the end, FUNCTIONS-5)', async () => {
    await expect(run('echo "Output file is empty" >&2; exit 0')).rejects.toThrow(/no output.*Output file is empty/s);
  });

  it('rejects when the output is empty', async () => {
    await expect(run(': > "$1"')).rejects.toThrow(/no output/);
  });

  it('rejects on a non-zero exit code', async () => {
    await expect(run('printf x > "$1"; exit 3')).rejects.toThrow(/exited 3/);
  });
});
