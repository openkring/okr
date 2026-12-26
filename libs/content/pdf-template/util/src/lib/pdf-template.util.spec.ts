import '@angular/compiler';
import { describe, it, expect } from 'vitest';
import { TemplateVersionModel, type TemplateStatus } from '@okr/shared-models';
import {
  copyTemplate, copyTemplateVersion, newTemplate, newTemplateVersion, getTemplateIndex, prettifyJson, rollbackTarget,
} from './pdf-template.util';

describe('newTemplate', () => {
  it('sets tenants from tenantId', () => {
    const t = newTemplate('tenant1');
    expect(t.tenants).toEqual(['tenant1']);
  });

  it('has default status draft', () => {
    const t = newTemplate('tenant1');
    expect(t.status).toBe('draft');
  });

  it('has default outputFormat pdf', () => {
    const t = newTemplate('tenant1');
    expect(t.defaultOutputFormat).toBe('pdf');
  });
});

describe('newTemplateVersion', () => {
  it('creates version 1 by default', () => {
    const v = newTemplateVersion();
    expect(v.version).toBe(1);
  });

  it('creates version with status draft', () => {
    const v = newTemplateVersion();
    expect(v.status).toBe('draft');
  });
});

describe('prettifyJson', () => {
  it('indents valid compact JSON with 2 spaces', () => {
    expect(prettifyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
  });

  it('returns invalid JSON unchanged', () => {
    expect(prettifyJson('not json')).toBe('not json');
  });

  it('returns empty string unchanged', () => {
    expect(prettifyJson('')).toBe('');
  });
});

describe('getTemplateIndex', () => {
  it('includes name in index', () => {
    const t = newTemplate('t1');
    t.name = 'Rechnung Standard';
    const idx = getTemplateIndex(t);
    expect(idx).toContain('Rechnung Standard');
  });

  it('includes category in index', () => {
    const t = newTemplate('t1');
    t.category = 'invoice';
    const idx = getTemplateIndex(t);
    expect(idx).toContain('invoice');
  });
});

describe('copyTemplate', () => {
  function source() {
    const t = newTemplate('tenant1');
    t.okey = 'src1';
    t.name = 'Rechnung';
    t.category = 'invoice';
    t.language = 'fr';
    t.defaultOutputFormat = 'docx';
    t.attachQrSlip = true;
    t.sampleData = '{"a":1}';
    t.currentVersion = 3;
    t.draftVersion = 4;
    t.status = 'published';
    t.isArchived = true;
    t.createdAt = '2026-01-01';
    t.createdBy = 'u1';
    t.updatedAt = '2026-02-02';
    t.updatedBy = 'u2';
    return t;
  }

  it('drops the okey so a fresh document id is generated', () => {
    expect(copyTemplate(source(), '(Kopie)').okey).toBe('');
  });

  it('appends the suffix to the name', () => {
    expect(copyTemplate(source(), '(Kopie)').name).toBe('Rechnung (Kopie)');
  });

  it('keeps the settings of the source', () => {
    const c = copyTemplate(source(), '(Kopie)');
    expect(c.category).toBe('invoice');
    expect(c.language).toBe('fr');
    expect(c.defaultOutputFormat).toBe('docx');
    expect(c.attachQrSlip).toBe(true);
    expect(c.sampleData).toBe('{"a":1}');
  });

  it('starts as an unpublished draft without version history', () => {
    const c = copyTemplate(source(), '(Kopie)');
    expect(c.status).toBe('draft');
    expect(c.currentVersion).toBe(0);
    expect(c.draftVersion).toBeUndefined();
    expect(c.isArchived).toBe(false);
  });

  it('clears the audit fields', () => {
    const c = copyTemplate(source(), '(Kopie)');
    expect(c.createdAt).toBe('');
    expect(c.createdBy).toBe('');
    expect(c.updatedAt).toBe('');
    expect(c.updatedBy).toBe('');
  });

  it('recomputes the index from the new name', () => {
    expect(copyTemplate(source(), '(Kopie)').index).toBe(
      getTemplateIndex(copyTemplate(source(), '(Kopie)'))
    );
    expect(copyTemplate(source(), '(Kopie)').index).toContain('Kopie');
  });

  it('leaves the source untouched', () => {
    const s = source();
    copyTemplate(s, '(Kopie)');
    expect(s.okey).toBe('src1');
    expect(s.name).toBe('Rechnung');
    expect(s.currentVersion).toBe(3);
  });

  it('tolerates an empty suffix', () => {
    expect(copyTemplate(source(), '').name).toBe('Rechnung');
  });
});

describe('copyTemplateVersion', () => {
  function sourceVersion() {
    const v = newTemplateVersion(7);
    v.html = '<p>{{name}}</p>';
    v.css = 'p { color: red; }';
    v.partials = { header: '<h1>h</h1>' };
    v.assets = [{ key: 'a1', storagePath: 'p/a1.png', mimeType: 'image/png' }];
    v.status = 'published';
    v.changelog = 'initial';
    v.publishedAt = '2026-01-01';
    v.publishedBy = 'u1';
    return v;
  }

  it('copies the content into version 1 by default', () => {
    const c = copyTemplateVersion(sourceVersion());
    expect(c.version).toBe(1);
    expect(c.okey).toBe('1');
    expect(c.html).toBe('<p>{{name}}</p>');
    expect(c.css).toBe('p { color: red; }');
    expect(c.partials).toEqual({ header: '<h1>h</h1>' });
    expect(c.assets).toEqual([{ key: 'a1', storagePath: 'p/a1.png', mimeType: 'image/png' }]);
  });

  it('resets the publication state to draft', () => {
    const c = copyTemplateVersion(sourceVersion());
    expect(c.status).toBe('draft');
    expect(c.changelog).toBe('');
    expect(c.publishedAt).toBe('');
    expect(c.publishedBy).toBe('');
  });

  it('does not share the partials and assets containers with the source', () => {
    const s = sourceVersion();
    const c = copyTemplateVersion(s);
    c.partials['footer'] = '<p>f</p>';
    c.assets.push({ key: 'a2', storagePath: 'p/a2.png', mimeType: 'image/png' });
    expect(Object.keys(s.partials)).toEqual(['header']);
    expect(s.assets).toHaveLength(1);
  });

  it('accepts an explicit version number', () => {
    expect(copyTemplateVersion(sourceVersion(), 5).version).toBe(5);
  });
});

describe('copyTemplateVersion subject and text', () => {
  it('carries subject and text', () => {
    const source = { ...newTemplateVersion(3), subject: 'S', text: 'T' };
    const copy = copyTemplateVersion(source);
    expect([copy.subject, copy.text]).toEqual(['S', 'T']);
  });

  it('defaults subject and text to empty for a legacy version', () => {
    const legacy = { ...newTemplateVersion(3) } as Partial<ReturnType<typeof newTemplateVersion>>;
    delete legacy.subject;
    delete legacy.text;
    const copy = copyTemplateVersion(legacy as ReturnType<typeof newTemplateVersion>);
    expect([copy.subject, copy.text]).toEqual(['', '']);
  });
});

describe('copyTemplateVersion fields', () => {
  it('copyTemplateVersion keeps the fields', () => {
    const source = Object.assign(new TemplateVersionModel(), { fields: [{ id: 'f1', key: 'honorar', type: 'number', label: 'Honorar' }] });
    const copy = copyTemplateVersion(source, 3);
    expect(copy.fields).toEqual(source.fields);
    expect(copy.fields).not.toBe(source.fields);
    expect('fields' in copyTemplateVersion(new TemplateVersionModel(), 3)).toBe(false);
  });
});

describe('rollbackTarget', () => {
  const v = (version: number, status: TemplateStatus) => ({ version, status });

  it('goes to the previous version when it is published', () => {
    expect(rollbackTarget([v(1, 'published'), v(2, 'published'), v(3, 'published')], 3)).toBe(2);
  });

  it('skips a never-published draft below the current version', () => {
    expect(rollbackTarget([v(1, 'published'), v(2, 'draft'), v(3, 'published')], 3)).toBe(1);
  });

  it('skips a gap left by a discarded draft, whatever the order of the list', () => {
    expect(rollbackTarget([v(5, 'published'), v(2, 'published'), v(3, 'published')], 5)).toBe(3);
  });

  it('ignores versions at or above the current one', () => {
    expect(rollbackTarget([v(1, 'published'), v(2, 'published'), v(3, 'published')], 2)).toBe(1);
  });

  it('gives undefined when no published version lies below', () => {
    expect(rollbackTarget([v(1, 'draft'), v(2, 'published')], 2)).toBeUndefined();
    expect(rollbackTarget([v(1, 'published')], 1)).toBeUndefined();
    expect(rollbackTarget([], 3)).toBeUndefined();
  });
});
