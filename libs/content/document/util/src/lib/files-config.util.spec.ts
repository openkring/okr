import { describe, expect, it } from 'vitest';

import {
  documentMatchesNamePattern, FILES_CONFIG_DEFAULTS, filesConfigListId, filesConfigToParams, filesConfigUrl,
  folderOfListId, matchesAnyTag, matchesAnyType, matchesNamePattern, parseFilesConfig
} from './files-config.util';

const params = (q: Record<string, string>) => (name: string) => q[name] ?? null;

describe('folderOfListId / filesConfigListId', () => {
  it('maps root and f:<key> both ways', () => {
    expect(folderOfListId('root')).toBe('root');
    expect(folderOfListId('f:vorstand')).toBe('vorstand');
    expect(filesConfigListId({ folder: 'root' })).toBe('root');
    expect(filesConfigListId({ folder: 'vorstand' })).toBe('f:vorstand');
  });

  it('has no folder for other lists', () => {
    expect(folderOfListId('all')).toBeUndefined();
    expect(folderOfListId('t:gv')).toBeUndefined();
    expect(folderOfListId('f:')).toBeUndefined();
  });
});

describe('parseFilesConfig', () => {
  it('returns the defaults without params', () => {
    expect(parseFilesConfig('root', params({}))).toEqual(FILES_CONFIG_DEFAULTS);
  });

  it('reads every param', () => {
    const config = parseFilesConfig('f:vorstand', params({
      lock: '1', recursive: 'true', types: 'protokoll, info', tags: 'vorstand,,gv', name: ' *.pdf ',
      mime: 'pdf,image', view: 'grid', sort: 'dateOfDocLastUpdate', asc: '0', filters: '0',
    }));
    expect(config).toEqual({
      folder: 'vorstand', lockToFolder: true, recursive: true, types: ['protokoll', 'info'], tags: 'vorstand,gv',
      namePattern: '*.pdf', mime: ['pdf', 'image'], view: 'grid', sort: 'dateOfDocLastUpdate', sortAsc: false,
      showFilterBar: false,
    });
  });

  it('falls back on invalid values', () => {
    const config = parseFilesConfig('all', params({ lock: 'yes', view: 'tiles', sort: 'owner' }));
    expect(config.folder).toBe('root');
    expect(config.lockToFolder).toBe(false);
    expect(config.view).toBe('list');
    expect(config.sort).toBe('title');
  });
});

describe('filesConfigToParams / filesConfigUrl', () => {
  it('writes only what differs from the defaults', () => {
    expect(filesConfigToParams({ ...FILES_CONFIG_DEFAULTS })).toEqual({});
    expect(filesConfigUrl({ ...FILES_CONFIG_DEFAULTS })).toBe('/document/root/c-documents');
  });

  it('round-trips through parseFilesConfig', () => {
    const config = {
      ...FILES_CONFIG_DEFAULTS, folder: 'vorstand', lockToFolder: true, types: ['protokoll'], tags: 'vorstand,gv',
      namePattern: 'Protokoll *.pdf', mime: ['pdf' as const], view: 'grid' as const, sort: 'size' as const, sortAsc: false,
    };
    const url = new URL(filesConfigUrl(config), 'https://x');
    expect(url.pathname).toBe('/document/f%3Avorstand/c-documents');
    const listId = decodeURIComponent(url.pathname.split('/')[2]);
    expect(parseFilesConfig(listId, name => url.searchParams.get(name))).toEqual(config);
  });
});

describe('matchesNamePattern', () => {
  it('matches everything for an empty pattern', () => {
    expect(matchesNamePattern('a.pdf', '')).toBe(true);
    expect(matchesNamePattern(undefined, undefined)).toBe(true);
  });

  it('matches a plain pattern as a case-insensitive substring', () => {
    expect(matchesNamePattern('GV-Protokoll.pdf', 'protokoll')).toBe(true);
    expect(matchesNamePattern('Budget.xlsx', 'protokoll')).toBe(false);
  });

  it('matches * and ? against the whole name', () => {
    expect(matchesNamePattern('Protokoll-2026.PDF', '*.pdf')).toBe(true);
    expect(matchesNamePattern('Protokoll-2026.pdf.zip', '*.pdf')).toBe(false);
    expect(matchesNamePattern('Protokoll-2026.pdf', 'Protokoll-202?.pdf')).toBe(true);
    expect(matchesNamePattern('Protokoll-26.pdf', 'Protokoll-202?.pdf')).toBe(false);
  });

  it('handles several and leading/trailing stars, and stays fast on a hostile pattern', () => {
    expect(matchesNamePattern('a-b-c.pdf', '*b*.pdf')).toBe(true);
    expect(matchesNamePattern('abc', 'a*')).toBe(true);
    expect(matchesNamePattern('abc', '*c')).toBe(true);
    expect(matchesNamePattern('abc', '**')).toBe(true);
    expect(matchesNamePattern('ab', 'a?b')).toBe(false);
    const name = 'a'.repeat(5000) + 'b';
    const start = Date.now();
    expect(matchesNamePattern(name, '*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*c')).toBe(false);
    expect(Date.now() - start).toBeLessThan(200);
  });

  it('cuts a pattern from a link to the length a view keeps', () => {
    expect(parseFilesConfig('root', params({ name: 'x'.repeat(200) })).namePattern.length).toBe(50);
  });

  it('treats regex characters literally', () => {
    expect(matchesNamePattern('a+b (1).pdf', 'a+b (*).pdf')).toBe(true);
    expect(matchesNamePattern('aab (1).pdf', 'a+b (*).pdf')).toBe(false);
  });

  it('checks the file name or the title of a document', () => {
    expect(documentMatchesNamePattern('tenant/scs/doc/abc123.pdf', 'Protokoll GV', 'Protokoll*')).toBe(true);
    expect(documentMatchesNamePattern('tenant/scs/doc/Protokoll.pdf', '', 'Protokoll*')).toBe(true);
    expect(documentMatchesNamePattern('tenant/scs/doc/abc.pdf', 'Budget', 'Protokoll*')).toBe(false);
  });
});

describe('matchesAnyTag / matchesAnyType', () => {
  it('matches any whole tag, case-insensitive', () => {
    expect(matchesAnyTag('Vorstand, GV', 'gv')).toBe(true);
    expect(matchesAnyTag('vorstand', 'gv,vorstand')).toBe(true);
    expect(matchesAnyTag('vorstandssitzung', 'vorstand')).toBe(false);
    expect(matchesAnyTag('', 'gv')).toBe(false);
    expect(matchesAnyTag(undefined, '')).toBe(true);
  });

  it('matches any wanted type', () => {
    expect(matchesAnyType('protokoll', ['info', 'protokoll'])).toBe(true);
    expect(matchesAnyType('info', ['protokoll'])).toBe(false);
    expect(matchesAnyType(undefined, [])).toBe(true);
  });
});
