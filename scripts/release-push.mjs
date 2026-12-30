// The final push of a release. Parallel sessions bump `planning` on origin/main all the time, and git
// rejects a push as soon as origin has one commit the checkout lacks. A release never builds from
// `planning`, so when that is ALL origin has moved by, merge it and push. Any other change on origin
// (code, an app pointer) still stops here: it did not go through this release's gates.
// Merge, never rebase: the tag points at the release commit.
import { execFileSync } from 'node:child_process';

const IGNORED = new Set(['planning']);

/**
 * Pushes HEAD to origin/main, plus `tag` when given (all or nothing).
 * Throws when origin/main holds anything but planning changes, when both sides moved the planning
 * pointer in conflicting ways, or when the push itself fails. The checkout is then left unmerged.
 */
export function pushRelease({ cwd, tag = null, attempts = 3, beforePush = null }) {
  // submodule.recurse=false: a merge must not check out (and so reset) another session's planning edits.
  const git = (...args) => execFileSync('git', ['-c', 'submodule.recurse=false', ...args], { cwd, encoding: 'utf8' }).trim();
  const originMain = () => {
    git('fetch', '--quiet', '--no-recurse-submodules', 'origin', '+refs/heads/main:refs/remotes/origin/main');
    return git('rev-parse', 'refs/remotes/origin/main');
  };

  let origin = originMain();
  for (let attempt = 1; ; attempt++) {
    if (git('rev-list', '--count', `HEAD..${origin}`) !== '0') mergePlanning(git, origin);
    beforePush?.(attempt); // test hook
    try {
      execFileSync('git', ['push', ...(tag ? ['--atomic'] : []), 'origin', 'HEAD:main', ...(tag ? [tag] : [])], { cwd, stdio: 'inherit' });
      return;
    } catch (e) {
      // Retry only when origin moved again between the fetch and the push.
      const now = originMain();
      if (now === origin || attempt >= attempts) throw e;
      origin = now;
    }
  }
}

function mergePlanning(git, origin) {
  const changed = git('diff', '--name-only', '--ignore-submodules=none', `HEAD...${origin}`).split('\n').filter(Boolean);
  const foreign = changed.filter((path) => !IGNORED.has(path));
  if (foreign.length) {
    const more = foreign.length > 5 ? `, … (${foreign.length} paths)` : '';
    throw new Error(`origin/main has moved by more than planning: ${foreign.slice(0, 5).join(', ')}${more}`);
  }
  try {
    git('merge', '--no-edit', '-m', 'Merge origin/main (planning only) into the release', origin);
  } catch (e) {
    try { git('merge', '--abort'); } catch { /* the merge never started */ }
    throw new Error(`could not merge the planning change of origin/main: ${String(e.stdout || e.stderr || e.message).trim()}`);
  }
  console.log('  origin/main had moved by planning only — merged it.');
}
