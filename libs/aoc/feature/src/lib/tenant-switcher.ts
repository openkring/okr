import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { combineLatest, from, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { AlertController, IonButton, IonContent, IonIcon, IonPopover } from '@ionic/angular';

import { SvgIconPipe } from '@okr/shared-pipes';
import { I18nService } from '@okr/shared-i18n';
import { AppStore } from '@okr/shared-feature';
import { AppConfigService, PortalDeviceService } from '@okr/shared-data-access';
import { AlertService, resourceParams } from '@okr/shared-util-angular';
import {
  buildSwitcherEntries,
  TenantConfigMeta,
  TenantSwitcherEntry,
  TENANT_SWITCHER_I18N_KEYS,
} from '@okr/aoc-util';

import { switchToTenant } from './tenant-handoff';
import { TenantSwitcherGrid } from './tenant-switcher-grid';

import { contextMenuId } from '@okr/shared-util-core';
import { activeFirebaseApp } from '@okr/shared-config';
@Component({
  selector: 'okr-tenant-switcher',
  standalone: true,
  imports: [IonButton, IonContent, IonIcon, IonPopover, SvgIconPipe, TenantSwitcherGrid],
  styles: [`
    ion-popover { --width: 440px; --max-width: 92vw; }
    .switcher-title { padding: 12px 14px 0; font-size: 17px; font-weight: 600; color: var(--ion-color-medium); }
  `],
  template: `
    @if (isVisible()) {
      <ion-button id="{{ popupId }}" fill="clear"
                  [attr.title]="i18n.switcher_tooltip()" [attr.aria-label]="i18n.switcher_tooltip()">
        <ion-icon slot="icon-only" src="{{ 'apps' | svgIcon }}" />
      </ion-button>
      <ion-popover #switcherPopover trigger="{{ popupId }}" side="bottom" alignment="end">
        <ng-template>
          <ion-content>
            <div class="switcher-title">{{ i18n.switcher_title() }}</div>
            <okr-tenant-switcher-grid
              [entries]="entries()"
              [imgixBaseUrl]="imgixBaseUrl()"
              [currentLabel]="i18n.switcher_current()"
              (selectEntry)="onSelect($event, switcherPopover)" />
          </ion-content>
        </ng-template>
      </ion-popover>
    }
  `,
})
export class TenantSwitcher {
  protected readonly popupId = contextMenuId('okr_tenant_switcher_trigger');
  private readonly appStore = inject(AppStore);
  private readonly appConfigService = inject(AppConfigService);
  private readonly portalDevice = inject(PortalDeviceService);
  private readonly alertController = inject(AlertController);
  private readonly alertService = inject(AlertService);
  protected readonly i18n = inject(I18nService).translateAll(TENANT_SWITCHER_I18N_KEYS);

  private readonly currentTenantId = computed(() => this.appStore.env.tenantId);
  protected readonly imgixBaseUrl = computed(() => this.appStore.env.services.imgixBaseUrl);

  // The tenants the signed-in person can actually LOG IN to — NOT person.tenants. The person doc is
  // shared and collects a tenant id as soon as data is delivered there (a contact in someone else's
  // tenant), which would offer a tile to an app that only ever shows a login wall. A login needs a
  // users/{uid} doc plus an enabled Firebase Auth account; neither is readable client-side, hence
  // the self-scoped callable.
  private readonly loginTenantsResource = rxResource({
    params: resourceParams(() => ({ uid: this.appStore.currentUser()?.okey ?? '' })),
    stream: ({ params }) => {
      const none = { tenants: [] as string[], badges: {} as Record<string, number>, linked: [] as string[] };
      if (!params.uid) return of(none);
      const fn = httpsCallable<void, { tenants: string[]; badges?: Record<string, number>; linked?: string[] }>(
        getFunctions(activeFirebaseApp(), 'europe-west6'), 'listMyLoginTenants');
      return from(fn().then((result) => ({
        tenants: result.data.tenants ?? [], badges: result.data.badges ?? {}, linked: result.data.linked ?? [],
      }))).pipe(
        // A failed lookup hides the switcher rather than guessing from person.tenants.
        catchError(() => of(none)),
      );
    },
  });
  private readonly tenantIds = computed(() => this.loginTenantsResource.value()?.tenants ?? []);
  /** Tenants whose login is linked to this one: they open signed in without asking (2026-12-18). */
  private readonly linkedNow = signal<ReadonlySet<string>>(new Set());
  private readonly linked = computed(() => new Set([...(this.loginTenantsResource.value()?.linked ?? []), ...this.linkedNow()]));

  // Read every login tenant's app-config doc (world-readable) into a metadata map.
  private readonly configsResource = rxResource({
    params: resourceParams(() => ({ ids: this.tenantIds() })),
    stream: ({ params }) => {
      const ids = params.ids;
      if (!ids.length) return of(new Map<string, TenantConfigMeta>());
      return combineLatest(ids.map((id) => this.appConfigService.read(id))).pipe(
        map((configs) => {
          const m = new Map<string, TenantConfigMeta>();
          configs.forEach((c, i) => {
            if (c) m.set(ids[i], { appName: c.appName, logoUrl: c.logoUrl, appDomain: c.appDomain });
          });
          return m;
        }),
      );
    },
  });

  protected readonly entries = computed<TenantSwitcherEntry[]>(() =>
    buildSwitcherEntries(
      this.tenantIds(),
      this.currentTenantId(),
      this.configsResource.value() ?? new Map<string, TenantConfigMeta>(),
      this.loginTenantsResource.value()?.badges ?? {},
    ),
  );

  // Show only when there is at least one OTHER tenant to switch to.
  protected readonly isVisible = computed(() => this.entries().some((e) => !e.isCurrent));

  protected onSelect(entry: TenantSwitcherEntry, popover: IonPopover): void {
    void popover.dismiss();
    // Signed in there through a one-time handoff code (2026-12-18). A login that is not linked yet asks
    // for its password once. The portal reloads into the tenant; every other build opens the tenant's
    // own app in a new tab / `browse` (a raw window.open('_blank') after an await no-ops on native and in Safari).
    switchToTenant({
      alertController: this.alertController,
      toast: (message) => void this.alertService.showToast(message),
      labels: {
        title: this.i18n.switcher_link_title(), message: this.i18n.switcher_link_message(),
        placeholder: this.i18n.switcher_link_placeholder(), link: this.i18n.switcher_link_confirm(),
        plain: this.i18n.switcher_link_plain(), cancel: this.i18n.switcher_link_cancel(),
        wrongPassword: this.i18n.switcher_link_wrong(), tooManyAttempts: this.i18n.switcher_link_tooMany(),
      },
      isPortal: this.portalDevice.isPortal,
      linked: this.linked().has(entry.tenantId),
      tenantId: entry.tenantId,
      appName: entry.label,
      appUrl: entry.url,
      onLinked: (tenantId) => this.linkedNow.update((set) => new Set([...set, tenantId])),
    });
  }
}
