import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
});
