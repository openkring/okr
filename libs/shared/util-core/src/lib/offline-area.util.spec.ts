import { describe, expect, it } from 'vitest';

import { OFFLINE_ROOT_DIR, offlineAreaPath } from './offline-area.util';

describe('offline-area.util', () => {
  it('has the root dir', () => expect(OFFLINE_ROOT_DIR).toBe('offline'));
  it('builds the area path', () => expect(offlineAreaPath('scs', 'u1')).toBe('offline/scs/u1'));
});
