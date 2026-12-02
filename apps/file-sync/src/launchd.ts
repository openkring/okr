// apps/file-sync/src/launchd.ts
//
// The macOS launch agent that keeps `file-sync run` going (spec 1.190 §5.12): a plist in
// `~/Library/LaunchAgents`, loaded with `launchctl bootstrap gui/<uid>`. Started at login
// (`RunAtLoad`) and restarted when it dies (`KeepAlive`). Always execFile with argument arrays.
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { logDir } from './log';

export const AGENT_LABEL = 'ch.kring.file-sync';

/** Runs `launchctl` with the given arguments; rejects when it exits non-zero. */
export type LaunchctlRunner = (args: string[]) => Promise<void>;

export const runLaunchctl: LaunchctlRunner = (args) =>
  new Promise((resolve, reject) => {
    execFile('/bin/launchctl', args, (error) => (error ? reject(new Error(`launchctl ${args[0]} failed`)) : resolve()));
  });

/** The `launchctl` call itself failed (as opposed to writing the plist). */
export class LaunchctlError extends Error {
  public constructor() {
    super('launchctl failed');
    this.name = 'LaunchctlError';
  }
}

export function plistPath(home = homedir()): string {
  return join(home, 'Library', 'LaunchAgents', `${AGENT_LABEL}.plist`);
}

const xmlEscape = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface PlistOptions {
  /** Absolute path of the node binary (`process.execPath`). */
  nodePath: string;
  /** Absolute path of the bundled `main.js`. */
  scriptPath: string;
  /** The directory the program's stdout and stderr go to. */
  logDir: string;
}

/** The text of the launch agent's plist. */
export function plistText(options: PlistOptions): string {
  const arg = (value: string) => `    <string>${xmlEscape(value)}</string>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${AGENT_LABEL}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    arg(options.nodePath),
    arg(options.scriptPath),
    arg('run'),
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(join(options.logDir, 'file-sync.out.log'))}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(join(options.logDir, 'file-sync.err.log'))}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export interface LaunchdEnv {
  home?: string;
  uid: number;
  launchctl?: LaunchctlRunner;
  nodePath: string;
  scriptPath: string;
  /** Pause between polls and retries; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * A running agent needs a moment to stop after `bootout`; a `bootstrap` right away fails with
 * «5: Input/output error» (seen 2026-12-02 when updating a running sync). So wait until
 * `launchctl print` no longer finds it (at most BOOTOUT_MAX_POLLS × BOOTOUT_POLL_MS), then
 * bootstrap, retrying while launchd is still busy.
 */
export const BOOTOUT_POLL_MS = 250;
export const BOOTOUT_MAX_POLLS = 40;
export const BOOTSTRAP_ATTEMPTS = 4;
export const BOOTSTRAP_RETRY_MS = 1000;

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Writes the plist and loads it. An agent that is already loaded is replaced. */
export async function installAgent(env: LaunchdEnv): Promise<string> {
  const home = env.home ?? homedir();
  const launchctl = env.launchctl ?? runLaunchctl;
  const file = plistPath(home);
  const logs = logDir(home);
  mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
  mkdirSync(logs, { recursive: true });
  writeFileSync(file, plistText({ nodePath: env.nodePath, scriptPath: env.scriptPath, logDir: logs }));
  const sleep = env.sleep ?? realSleep;
  const service = `gui/${env.uid}/${AGENT_LABEL}`;
  await launchctl(['bootout', service]).catch(() => undefined); // not loaded yet
  for (let poll = 1; poll <= BOOTOUT_MAX_POLLS; poll++) {
    const stillLoaded = await launchctl(['print', service]).then(() => true, () => false);
    if (!stillLoaded) break;
    if (poll < BOOTOUT_MAX_POLLS) await sleep(BOOTOUT_POLL_MS);
  }
  for (let attempt = 1; ; attempt++) {
    try {
      await launchctl(['bootstrap', `gui/${env.uid}`, file]);
      return file;
    } catch {
      if (attempt >= BOOTSTRAP_ATTEMPTS) throw new LaunchctlError();
      await sleep(BOOTSTRAP_RETRY_MS);
    }
  }
}

/** Unloads the agent and removes the plist. Works when it is not loaded or not installed. */
export async function uninstallAgent(env: Pick<LaunchdEnv, 'home' | 'uid' | 'launchctl'>): Promise<void> {
  const home = env.home ?? homedir();
  const launchctl = env.launchctl ?? runLaunchctl;
  await launchctl(['bootout', `gui/${env.uid}/${AGENT_LABEL}`]).catch(() => undefined);
  rmSync(plistPath(home), { force: true });
}
