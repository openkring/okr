import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ENV } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';

import { TIMELINE_EDITOR_MIN_VERSION, TimelineEditorGate } from './timeline-editor-gate.service';

describe('TimelineEditorGate', () => {
  const readObjectStrict = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({ providers: [{ provide: FirestoreService, useValue: { readObjectStrict } }] });
  });

  it('is not released yet', () => {
    expect(TIMELINE_EDITOR_MIN_VERSION).toBeUndefined();
  });

  it('stays closed whatever minVersion says, outside trial mode', async () => {
    readObjectStrict.mockResolvedValue({ minVersion: '99.0.0' });
    const gate = TestBed.inject(TimelineEditorGate);
    if (gate.trial) return;   // trial mode (development builds) opens it by design
    await expect(gate.load()).resolves.toBe(false);
    await expect(gate.loadMayWrite()).resolves.toBe(false);
    expect(gate.open()).toBe(false);
  });

  describe('early apps', () => {
    const withEnv = (env: object) => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [{ provide: FirestoreService, useValue: { readObjectStrict } }, { provide: ENV, useValue: env }] });
      return TestBed.inject(TimelineEditorGate);
    };

    it('opens for the kring build without reading app-version', async () => {
      const gate = withEnv({ appId: 'kring' });
      if (gate.trial) return;
      expect(gate.open()).toBe(true);
      expect(gate.mayWrite()).toBe(true);
      await expect(gate.load()).resolves.toBe(true);
      expect(readObjectStrict).not.toHaveBeenCalled();
    });

    it('keys on the build, not on a tenant chosen at runtime', async () => {
      const gate = withEnv({ appId: 'kring', buildId: 'okr' });
      if (gate.trial) return;
      await expect(gate.load()).resolves.toBe(false);
    });

    it('stays closed for another app', async () => {
      const gate = withEnv({ appId: 'scs' });
      if (gate.trial) return;
      await expect(gate.load()).resolves.toBe(false);
    });
  });
});
