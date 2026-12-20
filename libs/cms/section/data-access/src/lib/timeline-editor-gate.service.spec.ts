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

  it('is released with 7.72.0', () => {
    expect(TIMELINE_EDITOR_MIN_VERSION).toBe('7.72.0');
  });

  it('opens once minVersion reaches that version', async () => {
    readObjectStrict.mockResolvedValue({ minVersion: '7.72.0' });
    const gate = TestBed.inject(TimelineEditorGate);
    if (gate.trial) return;   // trial mode (development builds) opens it by design
    await expect(gate.load()).resolves.toBe(true);
    await expect(gate.loadMayWrite()).resolves.toBe(true);
    expect(gate.open()).toBe(true);
  });

  it('stays closed while minVersion is below it', async () => {
    readObjectStrict.mockResolvedValue({ minVersion: '7.71.0' });
    const gate = TestBed.inject(TimelineEditorGate);
    if (gate.trial) return;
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
      readObjectStrict.mockResolvedValue({ minVersion: '7.71.0' });
      const gate = withEnv({ appId: 'kring', buildId: 'okr' });
      if (gate.trial) return;
      await expect(gate.load()).resolves.toBe(false);
    });

    it('stays closed for another app while minVersion is too low', async () => {
      readObjectStrict.mockResolvedValue({ minVersion: '7.71.0' });
      const gate = withEnv({ appId: 'scs' });
      if (gate.trial) return;
      await expect(gate.load()).resolves.toBe(false);
    });
  });
});
