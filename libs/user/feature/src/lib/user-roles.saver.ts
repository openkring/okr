import { inject, Injectable } from '@angular/core';
import { ToastController } from '@ionic/angular';

import { StepUpRunner } from '@okr/auth-feature';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PersonCollection, PersonModel, Roles, UserModel } from '@okr/shared-models';
import { error } from '@okr/shared-util-angular';
import { isUser } from '@okr/shared-util-core';
import { setUserRoles, UserService } from '@okr/user-data-access';
import { rolesChange, USER_I18N_KEYS } from '@okr/user-util';

/** Saves what the user editor holds; `false` = not (completely) saved, the editor stays open with its input. */
export type EditorSave = (edited: UserModel, person?: PersonModel) => Promise<boolean>;

export type RolesOutcome = 'unchanged' | 'saved' | 'cancelled' | 'failed';

/**
 * Saves the roles of a user apart from the other fields (spec 1.228, Plan F): the server op `setUserRoles` writes them, and
 * it asks for a fresh sign-in before it grants a sensitive role.
 */
@Injectable({ providedIn: 'root' })
export class UserRolesSaver {
  private readonly stepUp = inject(StepUpRunner);
  private readonly userService = inject(UserService);
  private readonly firestoreService = inject(FirestoreService);
  private readonly appStore = inject(AppStore);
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
   * The save of one open user editor: the roles first, then the linked person (privacy settings), then every other field of
   * the user. Cancelled or refused roles stop it before anything is written. It remembers the roles it saved, so a second
   * press after a failed write neither asks nor sends them again.
   * The user comes last because only that write shows a confirmation; it leaves the roles out, so the stored ones stay.
   * @param stored the user as it was when the editor opened
   */
  public editorSave(stored: UserModel, currentUser?: UserModel): EditorSave {
    let storedRoles: Roles = { ...stored.roles };
    return async (edited, person) => {
      // not a user of this tenant: nothing to save
      if (!isUser(edited, this.appStore.tenantId())) return true;
      const outcome = await this.saveRoles(edited.okey, storedRoles, edited.roles);
      if (outcome === 'cancelled' || outcome === 'failed') return false;
      storedRoles = { ...edited.roles };
      if (person) {
        if (!await this.firestoreService.updateModel<PersonModel>(PersonCollection, person, false, undefined, undefined, currentUser)) return false;
        this.appStore.reloadPersons();
      }
      const rest: Partial<UserModel> = { ...edited };
      delete rest.roles;
      return !!await this.userService.update(rest as UserModel, currentUser);
    };
  }
}
