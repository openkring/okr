import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';

import { removeCardFiles, withoutDetails } from './files';

const CARD = 't1_birthday_p1_2027';
const state = vi.hoisted(() => ({ deleteFiles: vi.fn() }));
vi.mock('../_storage/private-bucket', () => ({ privateBucket: () => ({ deleteFiles: state.deleteFiles }) }));

const storageError = () => Object.assign(new Error(`No such object: bucket/tenant/t1/congrats/${CARD}/x.html`), { code: 404 });
const failure = (run: Promise<unknown>) => run.then(() => undefined, (error: Error) => error);

describe('the key of a birthday card names its person', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('is not logged when the files are removed', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    state.deleteFiles = vi.fn().mockResolvedValue(undefined);
    await removeCardFiles('t1', CARD);
    expect(state.deleteFiles).toHaveBeenCalledWith({ prefix: `tenant/t1/congrats/${CARD}/` });
    expect(JSON.stringify(info.mock.calls)).not.toContain('p1');
  });
  it('is not part of the error of the removal, which still fails so that it is repeated', async () => {
    state.deleteFiles = vi.fn().mockRejectedValue(storageError());
    const error = await failure(removeCardFiles('t1', CARD));
    expect(error?.message).toContain('404');
    expect(`${error?.message}${error?.stack}${JSON.stringify(error)}`).not.toContain('p1');
  });
  it('is not part of the error of a read', async () => {
    const error = await failure(withoutDetails(() => Promise.reject(storageError())));
    expect(error).toMatchObject({ code: 'internal' });
    expect(`${error?.message}${error?.stack}`).not.toContain('p1');
    await expect(withoutDetails(async () => 5)).resolves.toBe(5);
  });
});
