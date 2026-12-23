import { Component, computed, inject, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { combineLatest, from, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { getFunctions, httpsCallable } from 'firebase/functions';
import {
  AlertController, IonBadge, IonContent, IonItem, IonItemOption, IonItemOptions, IonItemSliding, IonLabel, IonList, IonListHeader, IonNote,
} from '@ionic/angular';

import { activeFirebaseApp } from '@okr/shared-config';
import { AppConfigService, PortalDeviceService } from '@okr/shared-data-access';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { Header, ImgDirective, LegalLinks } from '@okr/shared-ui';
import { AlertService, resourceParams } from '@okr/shared-util-angular';
import { getImgixUrlWithAutoParams } from '@okr/shared-util-core';
import {
  buildChooserEntries, ChooserEntry, ChooserSource, chooserBadgeFor, chooseTenant, PORTAL_I18N_KEYS, readSavedTenants,
  removeSavedTenant, TENANT_SWITCHER_I18N_KEYS, TenantConfigMeta,
} from '@okr/aoc-util';

import { switchToTenant } from './tenant-handoff';

/** Never throws: reading `localStorage` itself throws where site data is blocked. */
function deviceStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The iOS portal's app chooser (spec 1.179 §6.2): the tenants opened on this device, the tenants the
 * person can log in to, and the tenants listed in the portal. Choosing one stores it and reloads the
 * app, which then starts as that tenant with its own login (one Firebase app per tenant).
 * Only routed in the runtime build (`kring-app --configuration runtime|portal`).
 */
@Component({
  selector: 'okr-portal-chooser-page',
  standalone: true,
  imports: [
    Header, ImgDirective, LegalLinks,
    IonBadge, IonContent, IonItem, IonItemOption, IonItemOptions, IonItemSliding, IonLabel, IonList, IonListHeader, IonNote,
  ],
  styles: [`
    .logo { width: 40px; height: 40px; margin-right: 12px; border-radius: 8px; }
    .empty { display: block; padding: 16px; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.portal_title() }" [showCloseButton]="false" />
    <ion-content>
      @if (entries().length === 0) {
        <ion-note class="empty ion-text-wrap" color="medium">{{ i18n.portal_empty() }}</ion-note>
      }
      @for (section of sections(); track section.source) {
        <ion-list>
          <ion-list-header>{{ section.title }}</ion-list-header>
          @for (entry of section.entries; track entry.tenantId) {
            <ion-item-sliding [disabled]="entry.source !== 'saved'">
              <ion-item button (click)="open(entry)" [detail]="true">
                @if (logoSrc(entry); as src) {
                  <img okrImg class="logo" slot="start" [src]="src" [alt]="entry.name" />
                }
                <ion-label>{{ entry.name }}</ion-label>
                @if (badgeFor(entry); as count) {
                  <ion-badge slot="end" color="danger">{{ count }}</ion-badge>
                }
              </ion-item>
              <ion-item-options side="end">
                @if (signedIn().has(entry.tenantId)) {
                  <ion-item-option color="medium" (click)="signOut(entry)">{{ i18n.portal_sign_out() }}</ion-item-option>
                }
                <ion-item-option color="danger" (click)="remove(entry)">{{ i18n.portal_remove() }}</ion-item-option>
              </ion-item-options>
            </ion-item-sliding>
          }
        </ion-list>
      }
      <okr-legal-links [i18n]="{ privacy: i18n.portal_privacy(), terms: i18n.portal_terms(), imprint: i18n.portal_imprint() }" />
    </ion-content>
  `,
})
export class PortalChooserPage {
  private readonly appStore = inject(AppStore);
  private readonly appConfigService = inject(AppConfigService);
  private readonly portalDevice = inject(PortalDeviceService);
  protected readonly i18n = inject(I18nService).translateAll(PORTAL_I18N_KEYS);
  private readonly switcherI18n = inject(I18nService).translateAll(TENANT_SWITCHER_I18N_KEYS);
  private readonly alertController = inject(AlertController);
  private readonly alertService = inject(AlertService);
  private readonly imgixBaseUrl = computed(() => this.appStore.env.services.imgixBaseUrl);

  private readonly saved = signal(readSavedTenants(deviceStorage()));
  /** Saved tenants, other than the open one, with a session on this device («Abmelden» offered). */
  protected readonly signedIn = signal<ReadonlySet<string>>(new Set());

  constructor() {
    void this.portalDevice.refresh(true);
    void this.loadSessions();
  }

  /** The tenants the person can log in to; needs a login in the tenant of this start. */
  private readonly loginTenantsResource = rxResource({
    params: resourceParams(() => ({ uid: this.appStore.currentUser()?.okey ?? '' })),
    stream: ({ params }) => {
      const none = { tenants: [] as string[], badges: {} as Record<string, number>, linked: [] as string[] };
      if (!params.uid) return of(none);
      const fn = httpsCallable<void, { tenants: string[]; badges?: Record<string, number>; linked?: string[] }>(
        getFunctions(activeFirebaseApp(), 'europe-west6'), 'listMyLoginTenants');
      return from(fn().then((result) => ({
        tenants: result.data.tenants ?? [], badges: result.data.badges ?? {}, linked: result.data.linked ?? [],
      })))
        .pipe(catchError(() => of(none)));
    },
  });

  private readonly listedResource = rxResource({
    stream: () => this.appConfigService.readListedTenantIds().pipe(catchError(() => of([] as string[]))),
  });

  private readonly allIds = computed(() => [...new Set([
    ...this.saved().map((t) => t.tenantId),
    ...(this.loginTenantsResource.value()?.tenants ?? []),
    ...(this.listedResource.value() ?? []),
  ])]);

  private readonly configsResource = rxResource({
    params: resourceParams(() => ({ ids: this.allIds() })),
    stream: ({ params }) => {
      if (!params.ids.length) return of(new Map<string, TenantConfigMeta>());
      return combineLatest(params.ids.map((id) => this.appConfigService.read(id).pipe(catchError(() => of(undefined))))).pipe(
        map((configs) => {
          const m = new Map<string, TenantConfigMeta>();
          configs.forEach((c, i) => {
            if (c) m.set(params.ids[i], { appName: c.appName, logoUrl: c.logoUrl, appDomain: c.appDomain });
          });
          return m;
        }),
      );
    },
  });

  protected readonly entries = computed(() => buildChooserEntries(
    this.saved(),
    this.loginTenantsResource.value()?.tenants ?? [],
    this.listedResource.value() ?? [],
    this.configsResource.value() ?? new Map<string, TenantConfigMeta>(),
  ));

  protected readonly sections = computed(() => {
    const titles: Record<ChooserSource, string> = {
      saved: this.i18n.portal_recent(), login: this.i18n.portal_mine(), listed: this.i18n.portal_listed(),
    };
    return (['saved', 'login', 'listed'] as const)
      .map((source) => ({ source, title: titles[source], entries: this.entries().filter((e) => e.source === source) }))
      .filter((s) => s.entries.length > 0);
  });

  protected logoSrc(entry: ChooserEntry): string {
    if (!entry.logoUrl || !this.imgixBaseUrl()) return '';
    return `${this.imgixBaseUrl()}/${getImgixUrlWithAutoParams(entry.logoUrl)}`;
  }

  /** Open chat, tasks and invitations of this entry's account (portal design 2026-12-13 §8). */
  protected badgeFor(entry: ChooserEntry): number | undefined {
    return chooserBadgeFor(entry.tenantId, this.appStore.env.tenantId, this.portalDevice.own(),
      this.portalDevice.others(), this.loginTenantsResource.value()?.badges ?? {});
  }

  protected open(entry: ChooserEntry): void {
    const storage = deviceStorage();
    const loginTenants = this.loginTenantsResource.value();
    const hasSession = entry.tenantId === this.appStore.env.tenantId || this.signedIn().has(entry.tenantId);
    // no session there yet, but a login of the person: hand over signed in (2026-12-18); a login that
    // is not linked yet asks for its password once. Any other tenant opens at its login, as before.
    if (hasSession || !this.appStore.currentUser() || !loginTenants?.tenants.includes(entry.tenantId)) {
      if (!storage || !chooseTenant(storage, entry.tenantId, Date.now())) return;
      globalThis.location.replace('/');
      return;
    }
    switchToTenant({
      alertController: this.alertController,
      toast: (message) => void this.alertService.showToast(message),
      labels: {
        title: this.switcherI18n.switcher_link_title(), message: this.switcherI18n.switcher_link_message(),
        placeholder: this.switcherI18n.switcher_link_placeholder(), link: this.switcherI18n.switcher_link_confirm(),
        plain: this.switcherI18n.switcher_link_plain(), cancel: this.switcherI18n.switcher_link_cancel(),
        wrongPassword: this.switcherI18n.switcher_link_wrong(), tooManyAttempts: this.switcherI18n.switcher_link_tooMany(),
      },
      isPortal: true,
      linked: loginTenants.linked.includes(entry.tenantId),
      tenantId: entry.tenantId,
      appName: entry.name,
      appUrl: '/',
      onLinked: () => undefined,   // the app reloads into the tenant anyway
    });
  }

  protected remove(entry: ChooserEntry): void {
    const storage = deviceStorage();
    if (!storage) return;
    removeSavedTenant(storage, entry.tenantId);
    this.saved.set(readSavedTenants(storage));
  }

  /** «Abmelden» of a saved tenant that is not open: its pushes stop on this device, the entry stays. */
  protected async signOut(entry: ChooserEntry): Promise<void> {
    await this.portalDevice.signOutTenant(entry.tenantId);
    await this.loadSessions();
  }

  private async loadSessions(): Promise<void> {
    if (!this.portalDevice.isPortal) return;
    const current = this.appStore.env.tenantId;
    const ids = this.saved().map((t) => t.tenantId).filter((id) => id !== current);
    const flags = await Promise.all(ids.map((id) => this.portalDevice.hasSession(id).catch(() => false)));
    this.signedIn.set(new Set(ids.filter((_, i) => flags[i])));
  }
}
