// libs/content/esign/feature/src/lib/esign-view.modal.ts
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import {
  IonButton, IonIcon,
  IonContent, IonGrid, IonRow, IonCol, IonLabel, IonChip,
  IonList, IonItem, IonNote, ModalController, ToastController,
} from '@ionic/angular';
import { Browser } from '@capacitor/browser';

import { EsignRecord, EsignSignee } from '@okr/shared-models';
import { SvgIconPipe } from '@okr/shared-pipes';
import { Header } from '@okr/shared-ui';
import { EsignService } from '@okr/content-esign-data-access';
import { I18nService } from '@okr/shared-i18n';
import { ESIGN_I18N_KEYS, EsignI18n, isContractRun } from '@okr/content-esign-util';
import { fill, hasRole } from '@okr/shared-util-core';
import { AppStore } from '@okr/shared-feature';
import { dismissOverlay } from '@okr/shared-util-angular';
import { activeFirebaseApp } from '@okr/shared-config';

@Component({
  selector: 'okr-esign-view-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    SvgIconPipe, Header,
    IonButton, IonIcon,
    IonContent, IonGrid, IonRow, IonCol, IonLabel, IonChip,
    IonList, IonItem, IonNote,
    DatePipe,
  ],
  styles: [`
    .preview-frame { width: 100%; height: 60vh; border: none; }
    .signee-row { display: flex; align-items: center; gap: 8px; padding: 4px 0; }
    .meta-label { font-size: 0.75rem; color: var(--ion-color-medium); }
    .meta-value { font-size: 0.9rem; }
    ion-chip { font-size: 0.75rem; height: 20px; }
    .section-title { font-weight: 600; margin: 12px 0 4px; font-size: 0.85rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .events-toggle { font-size: 0.8rem; color: var(--ion-color-primary); cursor: pointer; margin-top: 8px; }
  `],
  template: `
    <okr-header [i18n]="{ title: esign().documentName }" [isModal]="true" />

    <ion-content>
      <ion-grid>
        <!-- PDF Preview -->
        @if(previewUrl()) {
          <ion-row>
            <ion-col>
              <iframe [src]="previewUrl()" class="preview-frame" [title]="i18n.view_preview_title()"></iframe>
            </ion-col>
          </ion-row>
        }

        <!-- Summary -->
        <ion-row>
          <ion-col>
            <p class="section-title">{{ i18n.view_details() }}</p>
            <ion-list lines="none">
              <ion-item>
                <ion-label>
                  <p class="meta-label">{{ i18n.view_status() }}</p>
                  <ion-chip [outline]="true" size="small"
                    [color]="esignService.statusColor(esign().documentStatus)">
                    {{ esignService.statusLabel(esign().documentStatus) }}
                  </ion-chip>
                </ion-label>
              </ion-item>
              <ion-item>
                <ion-label>
                  <p class="meta-label">{{ i18n.view_initiator() }}</p>
                  <p class="meta-value">{{ esign().initiatorAliasName }}</p>
                </ion-label>
              </ion-item>
              <ion-item>
                <ion-label>
                  <p class="meta-label">{{ i18n.view_signature_mode() }}</p>
                  <p class="meta-value">{{ esign().signatureMode }} ({{ esign().jurisdiction }})</p>
                </ion-label>
              </ion-item>
              @if(isContract()) {
                <ion-item>
                  <ion-label>
                    <p class="meta-value">{{ i18n.contract_file() }}</p>
                  </ion-label>
                </ion-item>
              }
            </ion-list>
          </ion-col>
        </ion-row>

        <!-- Signees -->
        <ion-row>
          <ion-col>
            <p class="section-title">{{ i18n.view_signees() }}</p>
            @for(signee of esign().signees; track signee.signeeId) {
              <div class="signee-row">
                <ion-chip [outline]="true" size="small"
                  [color]="signeeStatusColor(signee.signStatus)">
                  {{ signeeStatusLabel(signee.signStatus) }}
                </ion-chip>
                <ion-label>
                  <p class="meta-value">{{ signee.name ?? signee.email }}</p>
                  <p class="meta-label">{{ signee.email }}</p>
                  @if(signee.signedTime) {
                    <p class="meta-label">{{ i18n.view_signed_at() }} {{ signee.signedTime.toDate() | date }}</p>
                  }
                  @if(signee.signeeComment) {
                    <p class="meta-label">{{ signee.signeeComment }}</p>
                  }
                </ion-label>
                @if(canResend(signee)) {
                  <ion-button size="small" fill="outline" (click)="resendInvitation(signee)">
                    {{ i18n.view_resend() }}
                  </ion-button>
                }
              </div>
            }
          </ion-col>
        </ion-row>

        <!-- Events (collapsible) -->
        <ion-row>
          <ion-col>
            <p class="events-toggle" (click)="showEvents.set(!showEvents())">
              {{ showEvents() ? i18n.view_events_hide() : i18n.view_events_show() }}
            </p>
            @if(showEvents()) {
              @for(event of esign().events; track event.at) {
                <ion-note>{{ event.type }} — {{ event.at.toDate() | date:'short' }}</ion-note>
              }
            }
          </ion-col>
        </ion-row>

        <!-- Actions (content buttons; a view has nothing to save, so no change-confirmation) -->
        <ion-row>
          @if(canUseRun()) {
            <ion-col size="12" size-md="4">
              <ion-button expand="block" fill="outline" (click)="refresh()">
                <ion-icon src="{{ 'reload' | svgIcon }}" slot="start" />
                {{ i18n.view_refresh() }}
              </ion-button>
            </ion-col>
          }
          @if(!isContract() && esign().documentStatus === 'signed') {
            <ion-col size="12" size-md="4">
              <ion-button expand="block" fill="outline" (click)="downloadSigned()">
                <ion-icon src="{{ 'download' | svgIcon }}" slot="start" />
                {{ i18n.view_download() }}
              </ion-button>
            </ion-col>
          }
          @if(!isContract()) {
            <ion-col size="12" size-md="4">
              <ion-button expand="block" fill="outline" color="danger" (click)="requestDelete()">
                <ion-icon src="{{ 'trash' | svgIcon }}" slot="start" />
                {{ i18n.view_delete() }}
              </ion-button>
            </ion-col>
          }
        </ion-row>
      </ion-grid>
    </ion-content>
  `
})
export class EsignViewModal {
  public readonly esign = input.required<EsignRecord>();

  protected readonly esignService   = inject(EsignService);
  private readonly modalController  = inject(ModalController);
  private readonly toastController  = inject(ToastController);
  private readonly sanitizer        = inject(DomSanitizer);
  private readonly appStore         = inject(AppStore);

  protected readonly isContract     = computed(() => isContractRun(this.esign()));
  // preview and resend of a contract run are refused to everyone but treasurers and admins
  protected readonly canUseRun      = computed(() => !this.isContract() || hasRole('treasurer', this.appStore.currentUser()));

  // Direct inject (no store): EsignStore opens this modal, importing it back would be circular.
  protected readonly i18n           = inject(I18nService).translateAll(ESIGN_I18N_KEYS) as EsignI18n;

  protected readonly previewUrl     = signal<SafeResourceUrl | null>(null);
  protected readonly showEvents     = signal(false);
  protected readonly loading        = signal(false);

  protected async refresh(): Promise<void> {
    this.loading.set(true);
    try {
      const details = await this.esignService.getDocumentDetails(this.esign().esignId);
      const url = (details['previewUrl'] ?? details['documentUrl']) as string | undefined;
      if (url) this.previewUrl.set(this.sanitizer.bypassSecurityTrustResourceUrl(url));
    } catch {
      const toast = await this.toastController.create({
        message: this.i18n.view_preview_error(),
        duration: 3000,
        color: 'danger',
      });
      await toast.present();
    } finally {
      this.loading.set(false);
    }
  }

  protected async downloadSigned(): Promise<void> {
    const path = this.esign().signedPdfPath;
    if (!path) return;
    const { getStorage, ref, getDownloadURL } = await import('firebase/storage');
    const url = await getDownloadURL(ref(getStorage(activeFirebaseApp()), path));
    await Browser.open({ url });
  }

  protected async resendInvitation(signee: EsignSignee): Promise<void> {
    try {
      await this.esignService.resendInvitation(this.esign().esignId, signee.signeeId);
      const toast = await this.toastController.create({
        message: fill(this.i18n.view_resend_ok(), { email: signee.email }),
        duration: 2000,
        color: 'success',
      });
      await toast.present();
    } catch {
      const toast = await this.toastController.create({
        message: this.i18n.view_resend_error(),
        duration: 3000,
        color: 'danger',
      });
      await toast.present();
    }
  }

  protected async requestDelete(): Promise<void> {
    const { EsignDeleteConfirmModal } = await import('./esign-delete-confirm.modal');
    const modal = await this.modalController.create({
      component: EsignDeleteConfirmModal,
      componentProps: { esign: this.esign() },
    });
    await modal.present();
    const { role } = await modal.onWillDismiss();
    if (role === 'confirm') {
      try {
        await this.esignService.deleteEsign(this.esign().esignId);
        dismissOverlay(this.modalController, null, 'deleted');
      } catch {
        const toast = await this.toastController.create({
          message: this.i18n.view_doc_delete_error(),
          duration: 3000,
          color: 'danger',
        });
        await toast.present();
      }
    }
  }

  protected canResend(signee: EsignSignee): boolean {
    return this.canUseRun() && (signee.signStatus === 'pending' || signee.signStatus === 'in-progress');
  }

  protected signeeStatusLabel(status: EsignSignee['signStatus']): string {
    const map: Record<EsignSignee['signStatus'], string> = {
      'on-hold':     this.i18n.signee_on_hold(),
      'pending':     this.i18n.signee_pending(),
      'in-progress': this.i18n.signee_in_progress(),
      'signed':      this.i18n.signee_signed(),
      'rejected':    this.i18n.signee_rejected(),
    };
    return map[status] ?? status;
  }

  protected signeeStatusColor(status: EsignSignee['signStatus']): string {
    const map: Record<EsignSignee['signStatus'], string> = {
      'on-hold':    'medium',
      'pending':    'warning',
      'in-progress': 'primary',
      'signed':     'success',
      'rejected':   'danger',
    };
    return map[status] ?? 'medium';
  }
}
