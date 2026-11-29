import { describe, expect, it } from 'vitest';

import { MailAliasCollection, MailAliasModel, MailAliasModelName, mailAliasDocId } from './mail-alias.model';

describe('MailAliasModel', () => {
  it('is scoped to the given tenant and starts pending', () => {
    const alias = new MailAliasModel('scs');
    expect(alias.tenants).toEqual(['scs']);
    expect(alias.state).toBe('pending');
    expect(alias.kind).toBe('redirection');
    expect(alias.unconfirmedCount).toBe(0);
    expect(alias.error).toBeUndefined();
  });

  it('names its collection and model', () => {
    expect(MailAliasCollection).toBe('mailAliases');
    expect(MailAliasModelName).toBe('mailAlias');
  });
});

describe('mailAliasDocId', () => {
  it('replaces the dot of the source key so one source has one row', () => {
    expect(mailAliasDocId('responsibility.abc')).toBe('responsibility_abc');
    expect(mailAliasDocId('group.xyz')).toBe('group_xyz');
  });
});
