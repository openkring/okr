import { Injectable, inject } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import { DiaryPositionReading } from '@okr/content-diary-util';
import { ENV, activeFirebaseApp } from '@okr/shared-config';

/** Wraps the `recordDiaryPosition` callable (spec 1.245). Throws the callable's error. */
@Injectable({ providedIn: 'root' })
export class DiaryPositionService {
  private readonly env = inject(ENV);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  public async record(readings: DiaryPositionReading[]): Promise<void> {
    await httpsCallable<{ readings: DiaryPositionReading[] }, unknown>(this.functions, 'recordDiaryPosition')({ readings });
  }
}
