import { describe, expect, it } from 'vitest';
import type { MergeRow } from '@okr/shared-util-core';

import { decideContactUpsert } from './contact-upsert';

const row = (okey: string, createTimeMs: number, address: MergeRow['address']): MergeRow => ({ okey, createTimeMs, address });

describe('decideContactUpsert', () => {
  const scsEmail = row('a1', 1, { addressChannel: 'email', email: 'x@y.ch', isFavorite: true, tenants: ['scs'] });

  it('joins an equal email of another tenant (case-insensitive)', () => {
    expect(decideContactUpsert([scsEmail], 'email', 'X@y.ch', 'la21staefa')).toEqual({ kind: 'join', okey: 'a1' });
  });
  it('creates when the email differs', () => {
    expect(decideContactUpsert([scsEmail], 'email', 'other@y.ch', 'la21staefa')).toEqual({ kind: 'create' });
  });
  it('ignores archived rows', () => {
    const archived = row('a1', 1, { ...scsEmail.address, isArchived: true });
    expect(decideContactUpsert([archived], 'email', 'x@y.ch', 'la21staefa')).toEqual({ kind: 'create' });
  });
  it('is none when the row already carries the caller', () => {
    const mine = row('a1', 1, { ...scsEmail.address, tenants: ['scs', 'la21staefa'] });
    expect(decideContactUpsert([mine], 'email', 'x@y.ch', 'la21staefa')).toEqual({ kind: 'none' });
  });
  it('prefers a row already carrying the caller over an older one', () => {
    const mine = row('b2', 5, { ...scsEmail.address, tenants: ['la21staefa'] });
    expect(decideContactUpsert([scsEmail, mine], 'email', 'x@y.ch', 'la21staefa')).toEqual({ kind: 'none' });
  });
  it('joins the oldest of several matches', () => {
    const newer = row('a0', 9, { ...scsEmail.address });
    expect(decideContactUpsert([newer, scsEmail], 'email', 'x@y.ch', 'la21staefa')).toEqual({ kind: 'join', okey: 'a1' });
  });
  it('creates a dob row when another tenant holds a different date', () => {
    const dob = row('d1', 1, { addressChannel: 'dob', dob: '19800101', tenants: ['scs'] });
    expect(decideContactUpsert([dob], 'dob', '19800202', 'la21staefa')).toEqual({ kind: 'create' });
  });
  it('writes nothing for an empty value', () => {
    expect(decideContactUpsert([scsEmail], 'email', '', 'la21staefa')).toEqual({ kind: 'none' });
  });
  it('ignores rows of another channel', () => {
    const phone = row('p1', 1, { addressChannel: 'phone', phone: '+41791234567', tenants: ['scs'] });
    expect(decideContactUpsert([phone], 'email', 'x@y.ch', 'la21staefa')).toEqual({ kind: 'create' });
  });
});
