import { Component, DestroyRef, inject, input, signal } from '@angular/core';
import { IonAccordion, IonButton, IonCol, IonGrid, IonItem, IonLabel, IonNote, IonRow, ToastController } from '@ionic/angular';
import { getFunctions, httpsCallable } from 'firebase/functions';

import { activeFirebaseApp } from '@okr/shared-config';
import { copyToClipboardWithConfirmation, showToast } from '@okr/shared-util-angular';
import { ProfileI18n } from '@okr/profile-util';

interface LoginCode { code: string; expiresAt: number }

/**
 * «Mac verbinden» (spec 1.190 §5.3): the macOS file sync cannot sign in by itself, because
 * Firebase Auth enforces App Check on every sign-in. The person fetches a one-time code here
 * (valid 10 minutes, usable once) and types `file-sync login <tenant> --code <code>` on the Mac.
 * The panel also explains how to install, update and use the program; admins only (profile-edit.page).
 *
 * A component and not a `menuItems` row, like the maintenance panel: it only makes sense where the
 * bundle has the code behind it.
 */
@Component({
  selector: 'okr-mac-connect-accordion',
  standalone: true,
  imports: [IonAccordion, IonItem, IonLabel, IonGrid, IonRow, IonCol, IonNote, IonButton],
  styles: [`
    .code { font-family: monospace; font-size: 1.3em; letter-spacing: 0.05em; white-space: nowrap; }
    .command { font-family: monospace; user-select: all; word-break: break-all; }
  `],
  template: `
  <ion-accordion toggle-icon-slot="start" value="macConnect">
    <ion-item slot="header" [color]="color()">
      <ion-label>{{ i18n().macConnect_title() }}</ion-label>
    </ion-item>
    <div slot="content">
      <ion-grid>
        <ion-row>
          <ion-col>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">{{ i18n().macConnect_description() }}</ion-label>
            </ion-item>
          </ion-col>
        </ion-row>
        <ion-row>
          <ion-col>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">
                <h3>{{ i18n().macConnect_installTitle() }}</h3>
                <p>{{ i18n().macConnect_installText() }}</p>
                <p class="command">{{ installCommand }}</p>
              </ion-label>
            </ion-item>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">
                <h3>{{ i18n().macConnect_updateTitle() }}</h3>
                <p>{{ i18n().macConnect_updateText() }}</p>
                <p class="command">{{ updateCommand }}</p>
              </ion-label>
            </ion-item>
            <ion-item lines="none">
              <ion-label class="ion-text-wrap">
                <h3>{{ i18n().macConnect_useTitle() }}</h3>
                <p>{{ i18n().macConnect_useText() }}</p>
              </ion-label>
            </ion-item>
          </ion-col>
        </ion-row>
        @if (loginCode(); as lc) {
          <ion-row>
            <ion-col>
              <ion-item lines="none">
                <ion-label>{{ i18n().macConnect_code() }}</ion-label>
                <ion-note slot="end" class="code">{{ lc.code }}</ion-note>
              </ion-item>
              <ion-item lines="none">
                <ion-label class="ion-text-wrap">
                  <p>{{ i18n().macConnect_command() }}</p>
                  <p class="command">{{ command(lc.code) }}</p>
                  <p>{{ i18n().macConnect_validity() }}</p>
                </ion-label>
              </ion-item>
            </ion-col>
          </ion-row>
          <ion-row>
            <ion-col>
              <ion-button expand="block" color="medium" (click)="copy(lc.code)">{{ i18n().macConnect_copy() }}</ion-button>
            </ion-col>
          </ion-row>
        }
        <ion-row>
          <ion-col>
            <ion-button expand="block" [disabled]="busy()" (click)="createCode()">{{ i18n().macConnect_create() }}</ion-button>
          </ion-col>
        </ion-row>
      </ion-grid>
    </div>
  </ion-accordion>
  `,
})
export class MacConnectAccordion {
  private readonly toastController = inject(ToastController);
  private expiryTimer?: ReturnType<typeof setTimeout>;

  public constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.expiryTimer));
  }

  // inputs
  public readonly i18n = input.required<ProfileI18n>();
  public readonly tenantId = input.required<string>();
  public readonly color = input('primary');

  // commands are not translated (design 2026-12-02-file-sync-admin-install)
  protected readonly installCommand = 'pnpm file-sync:install';
  protected readonly updateCommand = 'git pull && pnpm file-sync:install';

  // state
  protected readonly loginCode = signal<LoginCode | undefined>(undefined);
  protected readonly busy = signal(false);

  protected command(code: string): string {
    return `file-sync login ${this.tenantId()} --code ${code}`;
  }

  protected async createCode(): Promise<void> {
    this.busy.set(true);
    this.clearCode(); // a code on screen is always one that still works
    try {
      const fn = httpsCallable<{ tenantId: string }, LoginCode>(getFunctions(activeFirebaseApp(), 'europe-west6'), 'createFileSyncLoginCode');
      const lc = (await fn({ tenantId: this.tenantId() })).data;
      this.loginCode.set(lc);
      this.expiryTimer = setTimeout(() => this.clearCode(), Math.max(0, lc.expiresAt - Date.now()));
    } catch (error) {
      const tooMany = (error as { code?: string } | undefined)?.code === 'functions/resource-exhausted';
      await showToast(this.toastController, tooMany ? this.i18n().macConnect_tooMany() : this.i18n().macConnect_failed());
    } finally {
      this.busy.set(false);
    }
  }

  private clearCode(): void {
    clearTimeout(this.expiryTimer);
    this.loginCode.set(undefined);
  }

  protected async copy(code: string): Promise<void> {
    await copyToClipboardWithConfirmation(this.toastController, this.command(code), this.i18n().macConnect_copied());
  }
}
