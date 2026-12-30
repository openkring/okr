import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CongratsTemplateModel } from '@okr/shared-models';
import { zurichStoreDate } from '@okr/shared-util-core';

import { congratsTemplateFolder, handleTemplateOp } from './template-ops';
import { FakeStore } from './testing';

const state = vi.hoisted(() => ({ bucket: undefined as unknown }));
vi.mock('../_storage/private-bucket', () => ({ privateBucket: () => state.bucket }));

const KEY = 't1_birthday';
const PATH = `congratsTemplates/${KEY}`;
const caller = { uid: 'uCA', personKey: 'pCA', tenants: ['t1'] };
const file = (name: string) => ({ filePath: `src/${name}`, fileName: name, fileType: 'image/svg+xml' });
const data = Buffer.from('<svg/>').toString('base64');

describe('handleTemplateOp', () => {
  let store: FakeStore;
  const op = (input: object, who = caller) => handleTemplateOp({ key: KEY, variant: 'female', ...input } as never, who, store.db);
  const files = () => store.docs.get(PATH)?.['files'] as Record<string, { filePath: string }>;
  beforeEach(() => {
    store = new FakeStore();
    state.bucket = store.bucket;
    store.docs.set(PATH, { ...new CongratsTemplateModel('t1'), senderName: 'Seeclub', title: '{anrede} {vorname}', files: { female: file('f.svg'), default: file('d.svg') } });
    store.files.add('src/f.svg').add('src/d.svg');
    store.docs.set('persons/pCA', { firstName: 'Kim', lastName: 'Muster', gender: 'male' });
  });

  it('hides a template of another app like a missing one', async () => {
    await expect(op({ op: 'templateRead' }, { ...caller, tenants: ['t2'] })).rejects.toMatchObject({ code: 'not-found' });
    await expect(op({ op: 'templateRead', key: 't9_birthday' })).rejects.toMatchObject({ code: 'not-found' });
  });

  it.each(['other', '__proto__', undefined])('refuses the variant %s', async (variant) =>
    expect(op({ op: 'templateRead', variant })).rejects.toMatchObject({ code: 'invalid-argument' }));

  it('reads the drawing of the variant only', async () => {
    expect(await op({ op: 'templateRead' })).toEqual({ fileType: 'image/svg+xml', data: Buffer.from('src/f.svg').toString('base64') });
    expect(await op({ op: 'templateRead', variant: 'male' })).toEqual({ fileType: '', data: '' });
  });

  it('replaces a drawing and leaves the others', async () => {
    await op({ op: 'templateUpload', fileName: 'neu.svg', fileType: 'image/svg+xml', data });
    expect(files()['female']).toMatchObject({ fileName: 'neu.svg', fileType: 'image/svg+xml' });
    expect(files()['female'].filePath.startsWith(congratsTemplateFolder('t1', KEY))).toBe(true);
    expect(files()['default'].filePath).toBe('src/d.svg');
    expect([...store.files].sort()).toEqual(['src/d.svg', files()['female'].filePath]);
  });

  it('refuses an unsupported upload and changes nothing', async () => {
    await expect(op({ op: 'templateUpload', fileName: 'x.pdf', fileType: 'application/pdf', data })).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(files()['female'].filePath).toBe('src/f.svg');
  });

  it('removes a drawing with its file', async () => {
    await op({ op: 'templateRemoveFile' });
    expect(Object.keys(files())).toEqual(['default']);
    expect([...store.files]).toEqual(['src/d.svg']);
  });

  it('sends the caller a test card in the chosen variant', async () => {
    await op({ op: 'templateTest' });
    await op({ op: 'templateTest', variant: 'male' });
    const [first, second] = store.list('congrats');
    expect(first).toMatchObject({
      recipientKey: 'pCA', recipientName: 'Kim Muster', date: zurichStoreDate(), showUntil: '', delivered: true, shownAt: '', templateKey: KEY,
      tenants: ['t1'], title: 'Liebe Kim', fileName: 'f.svg', authorUid: '',
    });
    expect(second).toMatchObject({ title: 'Lieber Kim', fileName: 'd.svg' });
    expect(first.id).not.toBe(second.id);
    expect(first.id).not.toContain('birthday');
  });

  it('needs a person for the test card', async () =>
    expect(op({ op: 'templateTest' }, { ...caller, personKey: '' })).rejects.toMatchObject({ code: 'failed-precondition' }));
});

it('keeps the drawings of a template apart from the cards', () =>
  expect(congratsTemplateFolder('t1', KEY)).toBe('tenant/t1/congrats-templates/t1_birthday/'));
