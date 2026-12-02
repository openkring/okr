// apps/file-sync/src/prompt.ts
//
// Reads the password on the terminal without echoing it. No dependency: readline with an output
// stream that swallows what readline would echo. The password lives only in the returned string.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

export function readPassword(prompt: string, input: NodeJS.ReadStream = process.stdin, output: NodeJS.WriteStream = process.stdout): Promise<string> {
  output.write(prompt);
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input, output: muted, terminal: input.isTTY === true });
  return new Promise((resolve) => {
    rl.once('line', (line) => {
      resolve(line); // before close(): its 'close' event resolves with '' otherwise
      rl.close();
      if (input.isTTY) output.write('\n');
    });
    rl.once('close', () => resolve(''));
  });
}
