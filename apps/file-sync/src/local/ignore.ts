// apps/file-sync/src/local/ignore.ts
//
// Files the sync never looks at: editor locks, Finder metadata, temporary downloads and the
// program's own `.file-sync/` directory (spec 1.190, Global Constraints). Each pattern is tested
// against the base name of every path segment, so a file inside `.file-sync/` is ignored too.

/** Name of the program's own state directory below the tenant root. */
export const STATE_DIR = '.file-sync';

function isIgnoredName(rawName: string): boolean {
  // APFS is case-insensitive and normalises names, so compare NFC and lower-cased.
  const name = rawName.normalize('NFC').toLowerCase();
  return (
    name === '.ds_store' ||
    name === 'icon\r' ||
    name === STATE_DIR ||
    name.startsWith('~$') ||
    name.startsWith('.~lock') ||
    name.startsWith('._') ||
    name.endsWith('.tmp') ||
    name.endsWith('.swp')
  );
}

/** True when the POSIX path (relative to the tenant root) must not be synced. */
export function isIgnored(relPath: string): boolean {
  return relPath.split('/').some((segment) => segment !== '' && isIgnoredName(segment));
}
