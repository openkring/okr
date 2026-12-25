import { inject, Injectable } from '@angular/core';
import { ToastController } from '@ionic/angular';

import { StepUpRunner } from '@okr/auth-feature';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { PersonCollection, PersonModel, Roles, UserModel } from '@okr/shared-models';
import { error } from '@okr/shared-util-angular';
import { isUser, notificationDiff, notificationSettingsOf, savedNotificationsOf } from '@okr/shared-util-core';
import { setUserRoles, UserService } from '@okr/user-data-access';
import { rolesChange, USER_I18N_KEYS } from '@okr/user-util';

/**
 * Saves what the user editor holds; `false` = not (completely) saved, the editor stays open with its input.
 * `onStored` gets the user as it is stored now, after each part that was written.
 */
export type EditorSave = (edited: UserModel, person?: PersonModel, onStored?: (stored: UserModel) => void) => Promise<boolean>;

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
  private readonly i18n = inject(I18nService).translateAll({
    update_error: USER_I18N_KEYS.update_error,
    privacy_error: USER_I18N_KEYS.update_privacy_error,
    other_tenant: USER_I18N_KEYS.other_tenant,
  });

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
   * The save of one open user editor: the roles first, then every other field of the user, then the linked person (privacy
   * settings, only passed when they changed). Cancelled or refused roles stop it before anything is written. The person
   * comes last, so a person that can not be saved costs none of the user's fields; the message says what is missing.
   * It remembers the roles it saved, so a second press after a failed write neither asks nor sends them again.
   * The write of the user leaves the roles out, so the stored ones stay. It leaves the notification settings out too: they
   * are written right after it, only the sources that changed, and not at all while the form still shows the effective
   * settings: an admin who edits only a note must not write an invoice choice that the reader had to repair.
   * @param stored the user as it was when the editor opened
   */
  public editorSave(stored: UserModel, currentUser?: UserModel): EditorSave {
    let current: UserModel = { ...stored };
    return async (edited, person, onStored) => {
      // the editor of such a user is read-only; should it get here anyway, it must not look saved
      if (!isUser(edited, this.appStore.tenantId())) {
        error(this.toastController, this.i18n.other_tenant());
        return false;
      }
      const outcome = await this.saveRoles(edited.okey, current.roles, edited.roles);
      if (outcome === 'cancelled' || outcome === 'failed') return false;
      current = { ...current, roles: { ...edited.roles } };
      onStored?.(current);
      const rest: Partial<UserModel> = { ...edited };
      delete rest.roles;
      if (!await this.userService.update(rest as UserModel, currentUser)) return false;
      const isNotificationChange = Object.keys(notificationDiff(notificationSettingsOf(current), edited.notifications)).length > 0;
      if (isNotificationChange && !await this.userService.saveNotifications(edited.okey, savedNotificationsOf(current), edited.notifications, currentUser)) {
        // everything else is stored: the next press writes the notifications again, a cancel goes back to the stored ones
        current = { ...edited, notifications: current.notifications };
        onStored?.(current);
        return false;
      }
      // unchanged settings stay as they are stored, so that a repaired invoice is still written with a later change
      current = isNotificationChange ? { ...edited } : { ...edited, notifications: current.notifications };
      onStored?.(current);
      if (person) {
        if (!await this.firestoreService.updateModel<PersonModel>(PersonCollection, person, false, undefined, this.i18n.privacy_error(), currentUser)) return false;
        this.appStore.reloadPersons();
      }
      return true;
    };
  }
}
