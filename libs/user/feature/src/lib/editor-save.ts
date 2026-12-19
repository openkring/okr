import { ElementRef, inject, signal } from '@angular/core';

import { dismissOverlay } from '@okr/shared-util-angular';

/** A write waits for the connection while offline; after this time the person may close the editor anyway. */
const LOCK_MS = 15_000;

/**
 * The save of an editor that stays open until everything is stored. While it runs the form is read-only (nothing typed
 * gets lost) and the editor can not be closed, then it closes itself: its own modal, not the topmost one.
 * Create it in a field initializer (injection context).
 */
export class EditorSaveRun {
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly saving = signal(false);
  private readonly locked = signal(false);

  public readonly isSaving = this.saving.asReadonly();
  /** hides the close icon */
  public readonly isLocked = this.locked.asReadonly();

  /** @param save `false` (refused, cancelled or failed) keeps the editor open with the input */
  public async run(save: () => Promise<boolean>): Promise<void> {
    if (this.saving()) return;
    const modal = this.element.nativeElement.closest('ion-modal');
    const unlock = (): void => {
      this.locked.set(false);
      if (modal) modal.canDismiss = true;
    };
    this.saving.set(true);
    this.locked.set(true);
    if (modal) modal.canDismiss = false;   // backdrop and back button
    const limit = setTimeout(unlock, LOCK_MS);
    try {
      const isSaved = await save();
      unlock();
      if (isSaved) await dismissOverlay(modal, undefined, 'confirm');
    } finally {
      clearTimeout(limit);
      unlock();
      this.saving.set(false);
    }
  }
}
