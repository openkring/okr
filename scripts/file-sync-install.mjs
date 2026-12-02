#!/usr/bin/env node
// pnpm file-sync:install — builds the Mac file sync (apps/file-sync) and installs it for this Mac user.
// Running it again is the update. Design: planning/specs/2026-12-02-file-sync-admin-install-design.md
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildEnv, installPaths, isFreshBuild, pathHint, shimText, shouldReinstallAgent } from './file-sync-install.logic.mjs';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(REPO, 'dist', 'apps', 'file-sync');

if (process.platform !== 'darwin') {
  console.error('file-sync läuft nur auf dem Mac.');
  process.exit(1);
}

const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });

const buildStarted = Date.now();
try {
  execFileSync('pnpm', ['nx', 'build', 'file-sync', '--configuration', 'production', '--skip-nx-cache'],
    { stdio: 'inherit', cwd: REPO, env: buildEnv(process.env) });
} catch {
  console.error('\nDer Build ist fehlgeschlagen; installiert wurde nichts.');
  process.exit(1);
}
const built = join(DIST, 'main.js');
if (!isFreshBuild(existsSync(built) ? statSync(built).mtimeMs : undefined, buildStarted)) {
  console.error(`\n${built} stammt nicht aus diesem Build; installiert wurde nichts.`);
  process.exit(1);
}

const paths = installPaths(homedir());
mkdirSync(paths.binDir, { recursive: true });
mkdirSync(paths.shimDir, { recursive: true });
copyFileSync(built, paths.mainJs);
copyFileSync(join(DIST, 'package.json'), join(paths.binDir, 'package.json'));
writeFileSync(paths.shim, shimText(process.execPath, paths.mainJs));
chmodSync(paths.shim, 0o755);

if (shouldReinstallAgent(existsSync(paths.plist))) {
  // re-points the launchd agent at this main.js and this node, and restarts it
  try {
    run(process.execPath, [paths.mainJs, 'install']);
  } catch {
    console.error('\nDas Programm ist aktualisiert, aber der automatische Abgleich liess sich nicht neu starten.');
    console.error('Ruf «file-sync install» gleich noch einmal auf.');
    process.exit(1);
  }
}

let version = '';
try {
  version = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', cwd: REPO }).trim();
} catch { /* not a git checkout */ }

console.log(`\n✔ file-sync${version ? ` (${version})` : ''} ist installiert: ${paths.shim}`);
const hint = pathHint(process.env.PATH, paths.shimDir);
if (hint) console.log(`\n${paths.shimDir} fehlt in deinem PATH. Trag diese Zeile in ~/.zshrc ein und öffne ein neues Terminal:\n  ${hint}`);
if (!existsSync(paths.plist)) {
  console.log('\nAls Nächstes: in der App Profil › Mac verbinden › «Code erzeugen», dann');
  console.log('  file-sync login <Mandant> --code <Code>');
  console.log('  file-sync install      # startet den Abgleich bei jeder Anmeldung am Mac');
}
