import { inject, Injectable } from '@angular/core';
import { ToastController } from '@ionic/angular';

import { StepUpRunner } from '@okr/auth-feature';
import { I18nService } from '@okr/shared-i18n';
import { Roles, UserModel } from '@okr/shared-models';
import { error } from '@okr/shared-util-angular';
import { setUserRoles, UserService } from '@okr/user-data-access';
import { deepEqual } from '@okr/shared-util-core';
import {
  convertFormsToUser, convertUserToAuthForm, convertUserToDisplayForm, convertUserToModelForm, convertUserToNotificationForm,
  convertUserToPrivacyForm, rolesChange, USER_I18N_KEYS
} from '@okr/user-util';

export type RolesOutcome = 'unchanged' | 'saved' | 'cancelled' | 'failed';

/**
 * Saves the roles of a user apart from the other fields (spec 1.228, Plan F): the server op `setUserRoles` writes them, and
 * it asks for a fresh sign-in before it grants a sensitive role.
 */
@Injectable({ providedIn: 'root' })
export class UserRolesSaver {
  private readonly stepUp = inject(StepUpRunner);
  private readonly userService = inject(UserService);
  private readonly toastController = inject(ToastController);
  private readonly i18n = inject(I18nService).translateAll({ update_error: USER_I18N_KEYS.update_error });

  /** Saves the roles if they differ from `stored`. Cancelling the dialog says nothing, a failure shows the normal save error. */
  public async saveRoles(uid: string, stored: Roles | undefined, edited: Roles | undefined): Promise<RolesOutcome> {
    const { added, removed } = rolesChange(stored, edited);
    if (added.length === 0 && removed.length === 0) return 'unchanged';
    try {
      return (await this.stepUp.run(() => setUserRoles(uid, edited ?? {}))) ? 'saved' : 'cancelled';
    } catch (ex) {
      console.error('UserRolesSaver.saveRoles', ex);
      error(this.toastController, this.i18n.update_error());
      return 'failed';
    }
  }

  /**
   * Saves an edited user: the roles first, then every other field. The second write leaves the roles out, so the stored
   * ones stay. If the roles were cancelled or refused and nothing else changed, there is nothing to write (and to confirm).
   * @param stored the user as it was before the editor opened: a copy, the editor changes its own object
   */
  public async saveUser(edited: UserModel, stored: UserModel, currentUser?: UserModel): Promise<void> {
    const outcome = await this.saveRoles(edited.okey, stored.roles, edited.roles);
    if ((outcome === 'cancelled' || outcome === 'failed') && !this.hasOtherChanges(edited, stored)) return;
    const rest: Partial<UserModel> = { ...edited };
    delete rest.roles;
    await this.userService.update(rest as UserModel, currentUser);
  }

  /** The editor fills in defaults on an old document; `stored` goes the same way, so they do not count as a change. */
  private hasOtherChanges(edited: UserModel, stored: UserModel): boolean {
    const untouched = convertFormsToUser(
      convertUserToAuthForm(stored), convertUserToDisplayForm(stored), convertUserToModelForm(stored),
      convertUserToNotificationForm(stored), convertUserToPrivacyForm(stored), { ...stored },
    );
    return !deepEqual({ ...edited, roles: undefined }, { ...untouched, roles: undefined });
  }
}
