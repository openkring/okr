// apps/file-sync/src/main.ts
//
// Entry point of the macOS file sync (spec 1.190). The commands arrive with Task 9; for now the
// program only prints its usage.
import { DE } from './i18n/de';

function main(argv: string[]): number {
  const [command] = argv;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    console.log(DE.usage);
    return 0;
  }
  console.error(DE.unknownCommand(command));
  return 2;
}

process.exitCode = main(process.argv.slice(2));
