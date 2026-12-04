import { describe, expect, it } from 'vitest';
import { systemComment } from './prospect-timeline';

describe('systemComment', () => {
  const doc = systemComment('kring', 'P1', 'Tenant bezahlt', '20261201120000');

  it('hangs on the prospect via the prefixed parentKey', () => expect(doc['parentKey']).toBe('prospect.P1'));
  it('is tagged system and authored by System', () => {
    expect(doc['tags']).toBe('system');
    expect(doc['authorName']).toBe('System');
  });
  it('carries the text, the time and the tenant', () => {
    expect(doc['description']).toBe('Tenant bezahlt');
    expect(doc['creationDateTime']).toBe('20261201120000');
    expect(doc['tenants']).toEqual(['kring']);
    expect(doc['isArchived']).toBe(false);
  });
});

describe('systemComment with tags', () => {
  it('takes other tags, e.g. mail for a sent follow-up', () => {
    const doc = systemComment('kring', 'P1', 'E-Mail gesendet: Hallo', '20261204120000', 'mail');
    expect(doc['tags']).toBe('mail');
    expect(doc['authorName']).toBe('System');
  });
});
