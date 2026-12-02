// Pure parts of `pnpm file-sync:install` (design 2026-12-02-file-sync-admin-install): where the Mac program
// and its `file-sync` command go, the shim text, and the PATH hint. No file system access here.
import { join } from 'node:path';

/** Keep in step with AGENT_LABEL in apps/file-sync/src/launchd.ts. */
const AGENT_LABEL = 'ch.kring.file-sync';

/** @returns {{ binDir: string, mainJs: string, shimDir: string, shim: string, plist: string }} */
export function installPaths(home) {
  const binDir = join(home, 'Library', 'Application Support', 'Kring', 'bin');
  const shimDir = join(home, '.local', 'bin');
  return {
    binDir,
    mainJs: join(binDir, 'main.js'),
    shimDir,
    shim: join(shimDir, 'file-sync'),
    plist: join(home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`),
  };
}

const shQuote = (s) => `"${s.replace(/(["\\$`])/g, '\\$1')}"`;

/** A POSIX shell script that runs main.js with this node, passing every argument through. */
export function shimText(nodePath, mainJs) {
  return `#!/bin/sh\n# written by pnpm file-sync:install — run it again after a Node update\nexec ${shQuote(nodePath)} ${shQuote(mainJs)} "$@"\n`;
}

/** The line to add to ~/.zshrc when shimDir is not on PATH, else undefined. */
export function pathHint(pathEnv, shimDir) {
  const strip = (p) => p.replace(/\/+$/, '');
  const onPath = (pathEnv ?? '').split(':').some((p) => p && strip(p) === strip(shimDir));
  return onPath ? undefined : 'export PATH="$HOME/.local/bin:$PATH"';
}

/** Only re-point an agent that is already installed; installing one stays the owner's choice. */
export function shouldReinstallAgent(plistExists) {
  return plistExists === true;
}

/**
 * The environment for `nx build`: without NX_WORKSPACE_ROOT_PATH, which some shells export and which makes
 * nx build another checkout while this script copies from this one (a stale or missing main.js), and without
 * the nx daemon, whose shared state in a checkout used by several sessions can fail the project graph
 * («Plugin worker … exited before the connection was established»).
 */
export function buildEnv(env) {
  const { NX_WORKSPACE_ROOT_PATH: _ignored, ...rest } = env;
  return { ...rest, NX_DAEMON: 'false' };
}

/** The copied main.js must come from this run's build, not from an older one left in dist. */
export function isFreshBuild(mainJsMtimeMs, buildStartedMs) {
  return typeof mainJsMtimeMs === 'number' && mainJsMtimeMs >= buildStartedMs;
}
