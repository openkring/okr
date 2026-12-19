import { Injectable, inject } from '@angular/core';
import { ModalController } from '@ionic/angular';

import { isReauthRequired } from '@okr/auth-util';

/**
 * Runs a sensitive server call (spec 1.228, Plan F). When the server answers `reauth-required`, the person confirms
 * in one shared dialog and the call is repeated once.
 *
 * `undefined` means cancelled: drop the action silently and keep the form. So `call` must return a value (e.g. the
 * result of the callable): a `Promise<void>` does not compile, its success could not be told from a cancel.
 */
@Injectable({ providedIn: 'root' })
export class StepUpRunner {
  private readonly modalController = inject(ModalController);
  private dialog: Promise<boolean> | undefined;
  private confirmations = 0;

  public async run<T extends NonNullable<unknown> | null>(call: () => Promise<T>): Promise<T | undefined> {
    const before = this.confirmations;
    try {
      return await call();
    } catch (error) {
      if (!isReauthRequired(error)) throw error;
      // confirmed while this call was under way (for another one): it only carried the old sign-in
      const confirmedMeanwhile = this.confirmations !== before;
      if (!confirmedMeanwhile && !(await this.confirm())) return undefined;
      return await call();
    }
  }

  private confirm(): Promise<boolean> {
    this.dialog ??= this.openDialog().finally(() => { this.dialog = undefined; });
    return this.dialog;
  }

  private async openDialog(): Promise<boolean> {
    // dynamic, and the modal is not in the barrel: the dialog stays out of the start bundle
    const { StepUpModal } = await import('./step-up.modal');
    const modal = await this.modalController.create({ component: StepUpModal });
    await modal.present();
    const { role } = await modal.onDidDismiss();
    if (role !== 'confirm') return false;
    this.confirmations++;
    return true;
  }
}
