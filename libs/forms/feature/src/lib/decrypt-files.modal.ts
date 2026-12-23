import { Component, input, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { IonButton, IonContent, IonInput, IonItem, IonLabel, IonList, IonNote, ModalController } from '@ionic/angular';
import { inject } from '@angular/core';

import { Header } from '@okr/shared-ui';

import { I18nService } from '@okr/shared-i18n';
import { EncryptedFileMetadata, decryptFile, FORM_I18N_KEYS, FormI18n } from '@okr/forms-util';
import { dismissOverlay } from '@okr/shared-util-angular';

@Component({
  selector: 'okr-decrypt-files-modal',
  standalone: true,
  imports: [
    Header, DecimalPipe,
    IonContent, IonList, IonItem, IonLabel, IonInput, IonNote, IonButton,
  ],
  template: `
    <okr-header [i18n]="{ title: i18n.decrypt_title() }" [isModal]="true" />
    <ion-content class="ion-padding">

      <ion-note color="medium" style="display:block; padding:12px; border-radius:8px; margin-bottom:16px;">
        {{ i18n.decrypt_hint() }}
      </ion-note>

      <ion-item>
        <ion-label position="stacked">{{ i18n.decrypt_password() }}</ion-label>
        <ion-input
          type="password"
          [value]="password()"
          (ionInput)="password.set($event.detail.value ?? '')"
          [placeholder]="i18n.decrypt_password_ph()"
          (keyup.enter)="decryptAll()"
        />
      </ion-item>

      @if (errorMsg()) {
        <ion-note color="danger" style="padding:4px 16px;">{{ errorMsg() }}</ion-note>
      }

      <ion-button
        expand="block"
        style="margin-top:16px;"
        [disabled]="!password() || decrypting()"
        (click)="decryptAll()"
      >
        {{ decrypting() ? i18n.decrypt_running() : i18n.decrypt_action() }}
      </ion-button>

      @if (files().length > 1) {
        <ion-list lines="inset" style="margin-top:16px;">
          @for (f of files(); track f.storageUrl) {
            <ion-item>
              <ion-label>
                <p>{{ f.mimeType }} · {{ (f.sizeBytes / 1024) | number:'1.0-0' }} KB</p>
              </ion-label>
            </ion-item>
          }
        </ion-list>
      }

      <ion-button expand="block" fill="outline" color="medium" (click)="dismiss()" style="margin-top:8px;">
        {{ i18n.close() }}
      </ion-button>
    </ion-content>
  `,
})
export class DecryptFilesModal {
  private readonly modalController = inject(ModalController);

  public readonly files = input.required<EncryptedFileMetadata[]>();

  // Direct inject (no store): the store opens this modal, importing it back would be circular.
  protected readonly i18n = inject(I18nService).translateAll(FORM_I18N_KEYS) as FormI18n;


  protected readonly password = signal('');
  protected readonly decrypting = signal(false);
  protected readonly errorMsg = signal('');

  protected async decryptAll(): Promise<void> {
    if (!this.password()) return;
    this.decrypting.set(true);
    this.errorMsg.set('');
    try {
      for (const file of this.files()) {
        const plaintext = await decryptFile(
          file.storageUrl,
          file.ivBase64,
          file.saltBase64,
          this.password(),
        );
        const blob = new Blob([plaintext], { type: file.mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = file.encryptedName || 'file';
        anchor.click();
        URL.revokeObjectURL(url);
      }
      await dismissOverlay(this.modalController, null, 'confirm');
    } catch {
      this.errorMsg.set(this.i18n.decrypt_failed());
    } finally {
      this.decrypting.set(false);
    }
  }

  protected dismiss(): void {
    dismissOverlay(this.modalController, null, 'cancel');
  }
}
