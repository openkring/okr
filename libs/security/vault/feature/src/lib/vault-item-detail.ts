import { Component, computed, inject, input, output } from '@angular/core';
import { AlertController, IonButton, IonButtons, IonCard, IonCardContent, IonIcon, IonItem, IonLabel, IonList, IonNote, IonTitle, IonToolbar } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ErrorNote } from '@okr/shared-ui';
import { confirm } from '@okr/shared-util-angular';
import { getFullName, prettyFormatDateTime } from '@okr/shared-util-core';
import { cardNumberLooksWrong, ITEM_FIELDS, PFX } from '@okr/security-vault-util';
import { VAULT_TYPE_ICONS, VaultField } from '@okr/security-vault-ui';
import { ColorIonic } from '@okr/shared-models';

import { VaultItemEditModal } from './vault-item-edit.modal';
import { VaultStore } from './vault.store';

/**
 * The right pane: one decrypted item. Concealed values stay masked until revealed; copying goes
 * through the store, which clears the clipboard after 90 s. Edit and delete act through the store.
 */
@Component({
  selector: 'okr-vault-item-detail',
  standalone: true,
  imports: [SvgIconPipe, VaultField, EmptyList, ErrorNote, IonToolbar, IonButtons, IonButton, IonIcon, IonTitle, IonCard, IonCardContent, IonList, IonItem, IonLabel, IonNote],
  styles: [`
    .notes { white-space: pre-wrap; }
    .meta ion-note { font-size: 13px; }
  `],
  template: `
    @let i18n = store.i18n;
    @if (!itemKey()) {
      <okr-empty-list [message]="i18n.detail_none()" />
    } @else {
      @switch (state()) {
        @case ('stale') { <okr-empty-list [message]="i18n.item_stale()" /> }
        @case ('broken') { <okr-empty-list [message]="i18n.error_broken()" /> }
        @case ('missing') { <okr-empty-list [message]="i18n.detail_none()" /> }
        @default {
          @if (payload(); as p) {
            <ion-toolbar color="light">
              @if (showBack()) {
                <ion-buttons slot="start">
                  <ion-button (click)="back.emit()" [attr.aria-label]="i18n.back()">
                    <ion-icon slot="icon-only" src="{{ 'arrow-back' | svgIcon }}" />
                  </ion-button>
                </ion-buttons>
              }
              <ion-title>
                <ion-icon src="{{ typeIcon() | svgIcon }}" aria-hidden="true" />
                {{ p.title }}
                @if (p.favorite) { <ion-icon src="{{ 'star' | svgIcon }}" color="warning" [attr.aria-label]="i18n.form_favorite()" /> }
              </ion-title>
              <ion-buttons slot="end">
                <ion-button (click)="edit()" [attr.aria-label]="i18n.detail_edit()" [title]="i18n.detail_edit()">
                  <ion-icon slot="icon-only" src="{{ 'edit' | svgIcon }}" />
                </ion-button>
                <ion-button (click)="remove()" [attr.aria-label]="i18n.delete()" [title]="i18n.delete()">
                  <ion-icon slot="icon-only" src="{{ 'trash' | svgIcon }}" />
                </ion-button>
              </ion-buttons>
            </ion-toolbar>

            <ion-card>
              <ion-card-content class="ion-no-padding">
                <ion-list lines="full">
                  @for (f of fields(); track f.key) {
                    <okr-vault-field [label]="f.label" [value]="f.value" [concealed]="f.concealed" [isUrl]="f.key === 'urls' || f.key === 'baseUrl'"
                      [showStrength]="f.key === 'password'" [i18n]="i18n" (copied)="store.copy($event)" />
                    @if (f.key === 'number' && cardWarning()) {
                      <okr-error-note [errors]="cardWarningMessages" [color]="warningColor" />
                    }
                  }
                  @for (c of p.custom; track $index) {
                    <okr-vault-field [label]="c.label" [value]="c.value" [concealed]="c.concealed" [i18n]="i18n" (copied)="store.copy($event)" />
                  }
                  @if (p.file; as file) {
                    <ion-item lines="full">
                      <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
                      <ion-label>
                        <h3>{{ file.name }}</h3>
                        <p>{{ fileSize() }}</p>
                      </ion-label>
                      <ion-button slot="end" fill="clear" (click)="download()" [disabled]="store.isBusy()" [attr.aria-label]="i18n.detail_download()" [title]="i18n.detail_download()">
                        <ion-icon slot="icon-only" src="{{ 'download' | svgIcon }}" />
                      </ion-button>
                    </ion-item>
                  }
                </ion-list>
              </ion-card-content>
            </ion-card>

            @if (p.notes) {
              <ion-card>
                <ion-card-content>
                  <ion-note>{{ i18n.detail_notes() }}</ion-note>
                  <div class="notes">{{ p.notes }}</div>
                </ion-card-content>
              </ion-card>
            }

            <ion-list lines="none" class="meta">
              @if (p.tags.length) {
                <ion-item><ion-label><p>{{ i18n.form_tags() }}</p><h3>{{ p.tags.join(', ') }}</h3></ion-label></ion-item>
              }
              @if (ownerName()) {
                <ion-item><ion-label><p>{{ i18n.detail_owner() }}</p><h3>{{ ownerName() }}</h3></ion-label></ion-item>
              }
              <ion-item><ion-label><p>{{ i18n.detail_vault() }}</p><h3>{{ vaultName() }}</h3></ion-label></ion-item>
              @if (lastChange()) {
                <ion-item><ion-label><p>{{ i18n.detail_lastChange() }}</p><h3>{{ lastChange() }}</h3></ion-label></ion-item>
              }
            </ion-list>
          }
        }
      }
    }
  `,
})
export class VaultItemDetail {
  protected readonly store = inject(VaultStore);
  private readonly alertController = inject(AlertController);

  public readonly itemKey = input<string | undefined>(undefined);
  /** a back arrow on narrow screens (drill-down) */
  public readonly showBack = input(false);
  public readonly back = output<void>();

  protected readonly warningColor = ColorIonic.Warning;
  protected readonly cardWarningMessages = [PFX + 'validation.cardNumber'];

  private readonly value = computed(() => {
    const k = this.itemKey();
    return k ? this.store.items().get(k) : undefined;
  });
  protected readonly state = computed(() => {
    const v = this.value();
    if (v === undefined) return 'missing';
    return typeof v === 'string' ? v : 'ok';
  });
  protected readonly payload = computed(() => {
    const v = this.value();
    return v && typeof v !== 'string' ? v : undefined;
  });
  private readonly meta = computed(() => {
    const k = this.itemKey();
    return k ? this.store.itemMeta()[k] : undefined;
  });

  protected readonly typeIcon = computed(() => VAULT_TYPE_ICONS[this.payload()?.type ?? 'note'] ?? 'lock-closed');
  protected readonly fields = computed(() => {
    const p = this.payload();
    if (!p) return [];
    const labels = this.store.i18n as unknown as Record<string, (() => string) | undefined>;
    return (ITEM_FIELDS[p.type] ?? [])
      .map((f) => ({ key: f.key, concealed: f.concealed, value: p.fields?.[f.key] ?? '', label: labels[`field_${f.key}`]?.() ?? f.key }))
      .filter((f) => !!f.value);
  });
  protected readonly cardWarning = computed(() => this.payload()?.type === 'creditCard' && cardNumberLooksWrong(this.payload()?.fields?.['number']));
  protected readonly fileSize = computed(() => {
    const size = this.payload()?.file?.size ?? 0;
    if (size >= 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  });
  private readonly vault = computed(() => {
    const vk = this.meta()?.vaultKey;
    return this.store.vaults().find((v) => v.okey === vk);
  });
  protected readonly vaultName = computed(() => this.vault()?.name ?? '');
  /** §10.2: the owner — the person of a personal vault, the office of an office vault */
  protected readonly ownerName = computed(() => {
    const v = this.vault();
    if (!v) return '';
    if (v.ownerKind === 'person') {
      const person = this.store.appStore.getPerson(v.ownerKey);
      return person ? getFullName(person.firstName, person.lastName) : '';
    }
    return this.store.ownerNames()[v.ownerKey] ?? '';
  });
  protected readonly lastChange = computed(() => {
    const m = this.meta();
    if (!m) return '';
    const when = prettyFormatDateTime(m.updatedAt);
    const person = this.store.appStore.getPerson(m.updatedBy);
    const who = person ? getFullName(person.firstName, person.lastName) : '';
    return [when, who].filter(Boolean).join(' · ');
  });

  protected async edit(): Promise<void> {
    const k = this.itemKey();
    const vk = this.meta()?.vaultKey;
    if (k && vk) await this.store.editItem(vk, k, VaultItemEditModal);
  }

  protected async remove(): Promise<void> {
    const k = this.itemKey();
    const vk = this.meta()?.vaultKey;
    if (!k || !vk) return;
    const i = this.store.i18n;
    if (!(await confirm(this.alertController, i.detail_deleteConfirm(), i.delete(), i.cancel(), true))) return;
    if (await this.store.deleteItem(vk, k)) this.back.emit();
  }

  /** decrypts on the device and hands the file to the browser; the Blob URL is revoked right after */
  protected async download(): Promise<void> {
    const k = this.itemKey();
    const name = this.payload()?.file?.name ?? 'download';
    if (!k) return;
    const blob = await this.store.downloadFile(k);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
}
