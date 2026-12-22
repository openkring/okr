import { Injectable, inject } from '@angular/core';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';

import type { DiaryBacklogRequest, DiaryBacklogResult } from '@okr/content-diary-util';
import { ENV, activeFirebaseApp } from '@okr/shared-config';

/**
 * Wraps the `exportDiaryBacklog` callable (spec 1.34 «Drive-Export»): writes the author's day entries of one
 * year into the Drive archive. Only the archive owner may call it; the server refuses everybody else.
 */
@Injectable({ providedIn: 'root' })
export class DiaryArchiveService {
  private readonly env = inject(ENV);

  private get functions() {
    const fns = getFunctions(activeFirebaseApp(), 'europe-west6');
    if (this.env.useEmulators) {
      try { connectFunctionsEmulator(fns, 'localhost', 5001); } catch { /* already connected */ }
    }
    return fns;
  }

  public async exportBacklog(request: DiaryBacklogRequest): Promise<DiaryBacklogResult> {
    // the server's own budget is 540 s; give the client a little more before it gives up
    const callable = httpsCallable<DiaryBacklogRequest, DiaryBacklogResult>(this.functions, 'exportDiaryBacklog', { timeout: 560_000 });
    return (await callable(request)).data;
  }
}
