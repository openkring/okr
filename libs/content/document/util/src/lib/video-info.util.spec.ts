import { describe, expect, it } from 'vitest';
import { DocumentModel } from '@okr/shared-models';

import { toVideoInfo } from './video-info.util';

describe('toVideoInfo', () => {
  it('takes the facts from the document, dates ready to show', () => {
    const doc = Object.assign(new DocumentModel('scs'), {
      fullPath: 'tenant/scs/folder/f1/album/a/clip.mov', mimeType: 'video/quicktime', size: 1234,
      dateOfDocCreation: '20260905', dateOfDocLastUpdate: '20260906', authorName: 'Anna Muster',
    });
    expect(toVideoInfo(doc)).toEqual({
      path: 'tenant/scs/folder/f1/album/a/clip.mov', mimeType: 'video/quicktime', size: 1234,
      created: '05.09.2026', modified: '06.09.2026', author: 'Anna Muster',
    });
  });

  it('leaves unknown facts empty', () => {
    const legacy = { fullPath: 'x.mp4' } as DocumentModel;
    expect(toVideoInfo(legacy)).toEqual({ path: 'x.mp4', mimeType: '', size: 0, created: '', modified: '', author: '' });
  });
});
