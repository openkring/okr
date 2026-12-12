import { describe, expect, it } from 'vitest';

import { ExternalDocModel, ProviderConnectionModel } from '@okr/shared-models';

import {
  activeConnectionOf, EXTDOC_FAILED_KEY, externalDocErrorKey, externalDocState, pickerConfigOf, readConnectReturn,
} from './external-doc.util';

function ref(patch: Partial<ExternalDocModel> = {}): ExternalDocModel {
  return Object.assign(new ExternalDocModel('scs'), {
    okey: 'r1', connectionKey: 'c1', upstreamVersion: '7', importedVersion: '7', latestDocumentKey: 'd1',
  }, patch);
}

function conn(patch: Partial<ProviderConnectionModel> = {}): ProviderConnectionModel {
  return Object.assign(new ProviderConnectionModel('scs'), { okey: 'c1', status: 'active' }, patch);
}

describe('externalDocState', () => {
  it('is ok when the newest version is imported and nothing is wrong', () => {
    expect(externalDocState(ref(), conn())).toBe('ok');
  });

  it('is pending while a change waits for its import', () => {
    expect(externalDocState(ref({ pendingChangeAt: '20261212101500' }), conn())).toBe('pending');
  });

  it('is pending when the known version is newer than the imported one', () => {
    expect(externalDocState(ref({ upstreamVersion: '8' }), conn())).toBe('pending');
  });

  it('is pending before the first import', () => {
    expect(externalDocState(ref({ importedVersion: '', latestDocumentKey: '' }), conn())).toBe('pending');
  });

  it('is error when the last import failed', () => {
    expect(externalDocState(ref({ lastError: '@content.externalDoc.error.tooLarge' }), conn())).toBe('error');
  });

  it('error wins over pending', () => {
    expect(externalDocState(ref({ lastError: '@content.externalDoc.error.failed', pendingChangeAt: '20261212101500' }), conn())).toBe('error');
  });

  it('is gone when the file was trashed or deleted in Google', () => {
    expect(externalDocState(ref({ upstreamGone: true }), conn())).toBe('gone');
  });

  it('gone wins over error and pending', () => {
    expect(externalDocState(ref({ upstreamGone: true, lastError: '@content.externalDoc.error.failed', upstreamVersion: '9' }), conn())).toBe('gone');
  });

  it('is reconnect when the connection expired', () => {
    expect(externalDocState(ref(), conn({ status: 'expired' }))).toBe('reconnect');
  });

  it('an expired connection wins over everything else', () => {
    const all = ref({ upstreamGone: true, lastError: '@content.externalDoc.error.failed', pendingChangeAt: '20261212101500', upstreamVersion: '9' });
    expect(externalDocState(all, conn({ status: 'expired' }))).toBe('reconnect');
  });

  it('is reconnect when the connection was revoked or is missing', () => {
    expect(externalDocState(ref(), conn({ status: 'revoked' }))).toBe('reconnect');
    expect(externalDocState(ref(), undefined)).toBe('reconnect');
  });
});

describe('activeConnectionOf', () => {
  it('is undefined without connections', () => {
    expect(activeConnectionOf([])).toBeUndefined();
  });

  it('skips revoked and archived connections', () => {
    expect(activeConnectionOf([conn({ status: 'revoked' }), conn({ okey: 'c2', isArchived: true })])).toBeUndefined();
  });

  it('prefers an active connection over an expired one', () => {
    const picked = activeConnectionOf([
      conn({ okey: 'old', status: 'expired', connectedAt: '20261213000000' }),
      conn({ okey: 'new', status: 'active', connectedAt: '20261201000000' }),
    ]);
    expect(picked?.okey).toBe('new');
  });

  it('takes the most recently connected among equals', () => {
    const picked = activeConnectionOf([
      conn({ okey: 'a', connectedAt: '20261201000000' }),
      conn({ okey: 'b', connectedAt: '20261210000000' }),
    ]);
    expect(picked?.okey).toBe('b');
  });

  it('offers an expired connection when there is no active one (so the user can reconnect)', () => {
    expect(activeConnectionOf([conn({ status: 'expired' })])?.status).toBe('expired');
  });
});

describe('readConnectReturn', () => {
  const grant = 'A'.repeat(43);

  it('is none on an ordinary visit', () => {
    expect(readConnectReturn('', '')).toEqual({ kind: 'none' });
    expect(readConnectReturn('?foo=1', '#bar')).toEqual({ kind: 'none' });
  });

  it('reads the grant of a successful return', () => {
    expect(readConnectReturn('?connected=1', `#grant=${grant}`)).toEqual({ kind: 'grant', grant });
  });

  it('reads the grant even without the query', () => {
    expect(readConnectReturn('', `#grant=${grant}`)).toEqual({ kind: 'grant', grant });
  });

  it('a failed return is failed', () => {
    expect(readConnectReturn('?connected=0', '')).toEqual({ kind: 'failed' });
  });

  it('a success without a well-formed grant is failed', () => {
    expect(readConnectReturn('?connected=1', '')).toEqual({ kind: 'failed' });
    expect(readConnectReturn('?connected=1', '#grant=short')).toEqual({ kind: 'failed' });
    expect(readConnectReturn('?connected=1', `#grant=${grant}x`)).toEqual({ kind: 'failed' });
  });

  it('decodes an url-encoded grant', () => {
    const g = 'abc-_' + 'x'.repeat(38);
    expect(readConnectReturn('?connected=1', `#grant=${encodeURIComponent(g)}`)).toEqual({ kind: 'grant', grant: g });
  });
});

describe('externalDocErrorKey', () => {
  it('passes the server i18n key through', () => {
    expect(externalDocErrorKey({ code: 'functions/failed-precondition', message: '@content.externalDoc.error.tooLarge' }))
      .toBe('@content.externalDoc.error.tooLarge');
  });

  it('maps anything else to the generic failure', () => {
    expect(externalDocErrorKey({ code: 'functions/internal', message: 'INTERNAL' })).toBe(EXTDOC_FAILED_KEY);
    expect(externalDocErrorKey(new Error('network'))).toBe(EXTDOC_FAILED_KEY);
    expect(externalDocErrorKey(undefined)).toBe(EXTDOC_FAILED_KEY);
    expect(externalDocErrorKey({ message: '@other.key' })).toBe(EXTDOC_FAILED_KEY);
  });
});

describe('pickerConfigOf', () => {
  const firebase = { apiKey: 'fb-key', messagingSenderId: '123456' };

  it('takes the key and app id from the app config', () => {
    expect(pickerConfigOf({ googlePickerApiKey: 'pk', googlePickerAppId: '999' }, firebase)).toEqual({ apiKey: 'pk', appId: '999' });
  });

  it('falls back to the Firebase web key and project number', () => {
    expect(pickerConfigOf({}, firebase)).toEqual({ apiKey: 'fb-key', appId: '123456' });
    expect(pickerConfigOf(undefined, firebase)).toEqual({ apiKey: 'fb-key', appId: '123456' });
  });

  it('ignores empty or non-string values', () => {
    expect(pickerConfigOf({ googlePickerApiKey: '', googlePickerAppId: 42 }, firebase)).toEqual({ apiKey: 'fb-key', appId: '123456' });
  });

  it('is undefined when nothing is configured', () => {
    expect(pickerConfigOf(undefined, { apiKey: '', messagingSenderId: '' })).toBeUndefined();
  });
});
