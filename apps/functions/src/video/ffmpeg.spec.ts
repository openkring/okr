import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runFfmpegToFile } from './ffmpeg';

/** A shell script stands in for ffmpeg: only its arguments, exit code and the file left behind matter here. */
describe('runFfmpegToFile', () => {
  let dir: string;
  let output: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ffmpeg-spec-'));
    output = path.join(dir, 'out.jpg');
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** `$out` is the output file, `$*` the arguments the binary was called with. */
  const run = async (script: string): Promise<void> => {
    const binary = path.join(dir, 'ffmpeg.sh');
    await writeFile(binary, `#!/bin/sh\nout='${output}'\n${script}\n`, { mode: 0o755 });
    await runFfmpegToFile(binary, ['-i', 'in.mov', output], output);
  };

  it('keeps the metadata dump (GPS position of a phone video) out of stderr', async () => {
    await expect(run('echo "args: $*" >&2')).rejects.toThrow(/args: -hide_banner -loglevel warning -i in\.mov/);
  });

  it('resolves when the output was written', async () => {
    await expect(run('printf x > "$out"')).resolves.toBeUndefined();
  });

  it('rejects when ffmpeg exits 0 without writing a file (seek past the end, FUNCTIONS-5)', async () => {
    await expect(run('echo "Output file is empty" >&2; exit 0')).rejects.toThrow(/no output.*Output file is empty/s);
  });

  it('rejects when the output is empty', async () => {
    await expect(run(': > "$out"')).rejects.toThrow(/no output/);
  });

  it('rejects on a non-zero exit code', async () => {
    await expect(run('printf x > "$out"; exit 3')).rejects.toThrow(/exited 3/);
  });
});
