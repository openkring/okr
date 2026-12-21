import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DONE_HEADING, THOUGHTS_HEADING } from './diary-export';
import { mergeDiaryFile } from './diary-export-merge';
import { DIARY_FILE_NAME, DiaryFile } from './diary-file';
import { parseDiaryMarkdown } from './diary-parse';
import { renderDiaryMarkdown } from './diary-render';

/**
 * Round-trips the real diary archive. The archive is personal data and never enters this
 * repository, so this suite only runs when DIARY_ARCHIVE points at it:
 *
 *   DIARY_ARCHIVE=/Users/bruno/gdrive/archive/202x pnpm nx test content-diary-util
 *
 * Without the variable — in CI, and for anyone but the archive's owner — it skips.
 */
const archive = process.env['DIARY_ARCHIVE'];

function collectDiaryFiles(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      collectDiaryFiles(path, found);
    } else if (DIARY_FILE_NAME.test(entry)) {
      found.push(path);
    }
  }
  return found;
}

describe.skipIf(!archive)('diary corpus round trip', () => {
  it('reproduces every archived diary file byte for byte', () => {
    const files = collectDiaryFiles(archive as string);
    expect(files.length).toBeGreaterThan(0);

    const mismatches: { path: string; at: number; expected: string; actual: string }[] = [];
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      const rendered = renderDiaryMarkdown(parseDiaryMarkdown(text));
      if (rendered !== text) {
        let at = 0;
        while (at < text.length && text[at] === rendered[at]) {
          at++;
        }
        mismatches.push({
          path,
          at,
          expected: JSON.stringify(text.slice(at, at + 60)),
          actual: JSON.stringify(rendered.slice(at, at + 60)),
        });
      }
    }

    const report = mismatches
      .slice(0, 20)
      .map(m => `${m.path}\n  first difference at char ${m.at}\n  expected ${m.expected}\n  actual   ${m.actual}`)
      .join('\n\n');
    expect(mismatches, `${mismatches.length} of ${files.length} files did not round-trip:\n\n${report}`).toHaveLength(0);
  });
});

/** The app's view of a file's own thoughts and done items, as a generated file — what an unchanged save writes. */
function ownSections(file: DiaryFile): DiaryFile {
  const run = (heading: string): string => {
    const start = file.sections.findIndex(s => s.heading === heading);
    if (start < 0) return '';
    let end = start + 1;
    while (end < file.sections.length && !file.sections[end].heading.startsWith('## ')) end++;
    return file.sections.slice(start, end).map((s, i) => (i === 0 ? s.content : `${s.heading}${s.content}`)).join('');
  };
  const text = run(THOUGHTS_HEADING).replace(/\n-{3}\n\*Original: \[[^\]]+\]\([^)]*\)\*\n?$/, '').trim();
  const items = run(DONE_HEADING).split('\n').map(l => /^-\s+(?:\[[ xX]\]\s*)?(.+)$/.exec(l.trim())?.[1].trim()).filter(Boolean);
  const sections = [{ heading: THOUGHTS_HEADING, content: `\n\n${text}\n` }];
  if (items.length > 0) sections.push({ heading: DONE_HEADING, content: `\n\n${items.map(i => `- [x] ${i}`).join('\n')}\n` });
  return { frontmatter: [], sections };
}

describe.skipIf(!archive)('diary corpus export merge', () => {
  // Reports file paths and character offsets only — never the diary text.
  it('keeps every archive file byte for byte when a save changes nothing', () => {
    const files = collectDiaryFiles(archive as string);
    const mismatches: string[] = [];
    for (const path of files) {
      const text = readFileSync(path, 'utf8');
      const file = parseDiaryMarkdown(text);
      const out = renderDiaryMarkdown(mergeDiaryFile(file, ownSections(file), ['text', 'done']));
      if (out !== text) {
        let at = 0;
        while (at < text.length && text[at] === out[at]) at++;
        mismatches.push(`${path} at char ${at}`);
      }
    }
    expect(mismatches, `${mismatches.length} of ${files.length} files changed:\n${mismatches.slice(0, 20).join('\n')}`).toHaveLength(0);
  });
});
