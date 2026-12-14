import {
  APP_BOOTSTRAP_LISTENER, EnvironmentInjector, Injectable, PLATFORM_ID, Provider, computed, inject,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { ToastController } from '@ionic/angular';
import { filter, firstValueFrom, of, switchMap } from 'rxjs';

import { KringDogTableService } from '@okr/games-kringdog-data-access';
import {
  INVITE_TTL_MS, KRINGDOG_INVITE_I18N_KEYS, hasDeclined, inviteName, isFreshInvite, nextInvite,
} from '@okr/games-kringdog-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { KringDogTableModel } from '@okr/shared-models';
import { AppNavigationService } from '@okr/shared-util-angular';
import { fill, isBrowser, isKioskOnly } from '@okr/shared-util-core';
import { FeatureStore } from '@okr/tenant-feature';

/** The feature id of KringDog in the catalogue: no listener in a club without it. */
const KRINGDOG_FEATURE_ID = 'kringdog';
const KRINGDOG_URL = '/kringdog';

type Listener = { personKey: string; tenantId: string };

/**
 * Shows an invitation to a live KringDog table (spec 1.227 «Live play») as a toast, in whatever page the member is.
 * One per app, started by `provideKringDogInvites()`.
 *
 * Listens while the member is signed in, the tenant's features are settled and `kringdog` is on. Each fresh
 * invitation shows once. «Annehmen» opens `/kringdog?table=<id>`, where the page takes the guest's seat (and records
 * the answer); an invitation that is no longer open shows «abgelaufen». «Ablehnen» sets only the member's own seat
 * to `accepted: false` (ruling R12): the table stays `invited` for the host to fill the seat again or cancel, and
 * the member is not asked again, not even after a reload. No invitation is shown while a live KringDog table is
 * open on this device (`/kringdog?table=…`): accepting would abandon it; leaving that page shows it.
 *
 * Imports nothing of `games-kringdog-feature`: the game itself stays in its lazy chunk.
 */
@Injectable({ providedIn: 'root' })
export class KringDogInvitesService {
  private readonly appStore = inject(AppStore);
  private readonly featureStore = inject(FeatureStore);
  private readonly tableService = inject(KringDogTableService);
  private readonly toastController = inject(ToastController);
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly i18nService = inject(I18nService);

  private readonly listener = computed<Listener | undefined>(() => {
    const user = this.appStore.currentUser();
    if (!this.appStore.fbUser() || !user?.personKey || isKioskOnly(user)) return undefined;
    // the same verdict as the menu and the route guard: rollouts and catalogue defaults included
    if (!this.featureStore.settled() || !this.featureStore.effective().has(KRINGDOG_FEATURE_ID)) return undefined;
    const tenantId = this.appStore.tenantId();
    return tenantId ? { personKey: user.personKey, tenantId } : undefined;
  }, { equal: (a, b) => a?.personKey === b?.personKey && a?.tenantId === b?.tenantId });

  /** invitations already shown on this device */
  private readonly shown = new Set<string>();
  /** the last list of open invitations, and whether a toast is on screen: one at a time, the next after it */
  private latest: KringDogTableModel[] = [];
  private toastOpen = false;

  constructor() {
    toObservable(this.listener).pipe(
      switchMap(l => (l ? this.tableService.invitesFor$(l.tenantId, l.personKey) : of<KringDogTableModel[]>([]))),
    ).subscribe(invites => this.onInvites(invites));
    // an invitation held back during a live game shows once the member leaves it
    this.router.events.pipe(filter(e => e instanceof NavigationEnd)).subscribe(() => this.onInvites(this.latest));
  }

  private onInvites(invites: KringDogTableModel[]): void {
    this.latest = invites;
    if (this.toastOpen) return;
    const personKey = this.listener()?.personKey;
    if (!personKey) return;
    const now = Date.now();
    const next = nextInvite(invites, this.shown, now, personKey);
    if (!next || this.inLiveGame()) return;
    this.shown.add(next.okey);
    this.toastOpen = true;
    void this.show(next, personKey, now).catch(e => console.error('KringDogInvitesService.show', e)).finally(() => {
      this.toastOpen = false;
      this.onInvites(this.latest); // an invitation that arrived meanwhile, if it is still open
    });
  }

  /** A live table is open on this device. */
  private inLiveGame(): boolean {
    const tree = this.router.parseUrl(this.router.url);
    const path = '/' + (tree.root.children['primary']?.segments.map(s => s.path).join('/') ?? '');
    return path === KRINGDOG_URL && !!tree.queryParams['table'];
  }

  private async text(key: string, params: Record<string, string> = {}): Promise<string> {
    return fill(await this.i18nService.translateOnce(key).catch(() => ''), params);
  }

  private async show(table: KringDogTableModel, personKey: string, now: number): Promise<void> {
    const k = KRINGDOG_INVITE_I18N_KEYS;
    const [message, accept, decline] = await Promise.all([
      this.text(k.text, { name: inviteName(table.hostName ?? '') }), this.text(k.accept), this.text(k.decline),
    ]);
    const left = INVITE_TTL_MS - (now - Date.parse(table.createdAt));
    const toast = await this.toastController.create({
      message,
      position: 'top',
      duration: Math.min(INVITE_TTL_MS, Math.max(left, 1000)), // the host's clock may be ahead
      buttons: [
        { text: accept, handler: () => { void this.accept(table.okey, personKey); } },
        { text: decline, role: 'cancel', handler: () => { void this.tableService.answer(table.okey, personKey, false); } },
      ],
    });
    await toast.present();
    await toast.onDidDismiss();
  }

  private async accept(tableId: string, personKey: string): Promise<void> {
    const t = await firstValueFrom(this.tableService.table$(tableId));
    if (t?.status !== 'invited' || !isFreshInvite(t.createdAt, Date.now()) || hasDeclined(t.seats, personKey)) {
      const toast = await this.toastController.create({ message: await this.text(KRINGDOG_INVITE_I18N_KEYS.expired), duration: 3000 });
      await toast.present();
      return;
    }
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink(KRINGDOG_URL);
    await this.router.navigate([KRINGDOG_URL], { queryParams: { table: tableId } });
  }
}

/** Starts the invitation listener after the app has bootstrapped (browser only): `provideKringDogInvites(),`. */
export function provideKringDogInvites(): Provider {
  return {
    provide: APP_BOOTSTRAP_LISTENER,
    multi: true,
    useFactory: () => {
      const platformId = inject(PLATFORM_ID);
      const environmentInjector = inject(EnvironmentInjector);
      return () => {
        if (!isBrowser(platformId)) return;
        environmentInjector.get(KringDogInvitesService);
      };
    },
  };
}
