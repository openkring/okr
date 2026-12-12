import {
  APP_BOOTSTRAP_LISTENER, EnvironmentInjector, Injectable, PLATFORM_ID, Provider, computed, inject,
} from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { Router } from '@angular/router';
import { ToastController } from '@ionic/angular';
import { firstValueFrom, of, switchMap } from 'rxjs';

import { SchieberTableService } from '@okr/games-schieber-data-access';
import { JassStorageFlag, jassUserKey, readStored } from '@okr/games-jasstafel-util';
import { INVITE_TTL_MS, SCHIEBER_INVITE_I18N_KEYS, SCHIEBER_LIVE_KEY, blocksInvites, inviteName, isFreshInvite, nextInvite } from '@okr/games-schieber-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SchieberTableModel } from '@okr/shared-models';
import { AppNavigationService } from '@okr/shared-util-angular';
import { fill, isBrowser, isKioskOnly } from '@okr/shared-util-core';
import { FeatureStore } from '@okr/tenant-feature';

/** The feature id of Schieber in the catalogue: no listener in a club without it. */
const SCHIEBER_FEATURE_ID = 'schieber';

type Listener = { personKey: string; tenantId: string };

/**
 * Shows an invitation to a live Schieber (spec 1.215 «Mode 2») as a toast, in whatever page the member is.
 * One per app, started by `provideSchieberInvites()`.
 *
 * Listens while the member is signed in, the tenant's features are settled and `schieber` is on. Each fresh
 * invitation shows once. «Annehmen» opens `/schieber?table=<id>`, where the page takes the guest's seat (and turns
 * the invitation into a game); an invitation that is no longer open shows «abgelaufen». «Ablehnen» declines it.
 *
 * Imports nothing of `games-schieber-feature`: the game itself stays in its lazy chunk.
 */
@Injectable({ providedIn: 'root' })
export class SchieberInvitesService {
  private readonly appStore = inject(AppStore);
  private readonly featureStore = inject(FeatureStore);
  private readonly tableService = inject(SchieberTableService);
  private readonly toastController = inject(ToastController);
  private readonly router = inject(Router);
  private readonly appNavigationService = inject(AppNavigationService);
  private readonly i18nService = inject(I18nService);

  private readonly listener = computed<Listener | undefined>(() => {
    const user = this.appStore.currentUser();
    if (!this.appStore.fbUser() || !user?.personKey || isKioskOnly(user)) return undefined;
    // the same verdict as the menu and the route guard: rollouts and catalogue defaults included
    if (!this.featureStore.settled() || !this.featureStore.effective().has(SCHIEBER_FEATURE_ID)) return undefined;
    const tenantId = this.appStore.tenantId();
    return tenantId ? { personKey: user.personKey, tenantId } : undefined;
  }, { equal: (a, b) => a?.personKey === b?.personKey && a?.tenantId === b?.tenantId });

  /** invitations already shown on this device */
  private readonly shown = new Set<string>();
  /** the last list of open invitations, and whether a toast is on screen: one at a time, the next after it */
  private latest: SchieberTableModel[] = [];
  private toastOpen = false;

  constructor() {
    toObservable(this.listener).pipe(
      switchMap(l => (l ? this.tableService.watchInvites(l.personKey, l.tenantId) : of<SchieberTableModel[]>([]))),
    ).subscribe(invites => this.onInvites(invites));
  }

  private onInvites(invites: SchieberTableModel[]): void {
    this.latest = invites;
    if (this.toastOpen) return;
    const now = Date.now();
    const next = nextInvite(invites, this.shown, now);
    if (!next || this.inLiveGame()) return;
    this.shown.add(next.okey);
    this.toastOpen = true;
    void this.show(next, now).catch(e => console.error('SchieberInvitesService.show', e)).finally(() => {
      this.toastOpen = false;
      this.onInvites(this.latest); // an invitation that arrived meanwhile, if it is still open
    });
  }

  /** A live game runs on this device: accepting would abandon it, so no invitation is shown meanwhile. */
  private inLiveGame(): boolean {
    const uid = this.appStore.fbUser()?.uid;
    if (!uid) return false;
    const flag: JassStorageFlag = { ok: true };
    return blocksInvites(readStored<unknown>(jassUserKey(SCHIEBER_LIVE_KEY, uid), flag));
  }

  private async text(key: string, params: Record<string, string> = {}): Promise<string> {
    return fill(await this.i18nService.translateOnce(key).catch(() => ''), params);
  }

  private async show(table: SchieberTableModel, now: number): Promise<void> {
    const k = SCHIEBER_INVITE_I18N_KEYS;
    const [message, accept, decline] = await Promise.all([
      this.text(k.text, { name: inviteName(table.hostName ?? '') }), this.text(k.accept), this.text(k.decline),
    ]);
    const left = INVITE_TTL_MS - (now - Date.parse(table.createdAt));
    const toast = await this.toastController.create({
      message,
      position: 'top',
      duration: Math.max(left, 1000),
      buttons: [
        { text: accept, handler: () => { void this.accept(table.okey); } },
        { text: decline, role: 'cancel', handler: () => { void this.tableService.setStatus(table.okey, 'declined'); } },
      ],
    });
    await toast.present();
    await toast.onDidDismiss();
  }

  private async accept(tableId: string): Promise<void> {
    const t = await firstValueFrom(this.tableService.watch(tableId));
    if (t?.status !== 'invited' || !isFreshInvite(t.createdAt, Date.now())) {
      const toast = await this.toastController.create({ message: await this.text(SCHIEBER_INVITE_I18N_KEYS.expired), duration: 3000 });
      await toast.present();
      return;
    }
    this.appNavigationService.resetLinkHistory(this.router.url);
    this.appNavigationService.pushLink('/schieber');
    await this.router.navigate(['/schieber'], { queryParams: { table: tableId } });
  }
}

/** Starts the invitation listener after the app has bootstrapped (browser only): `provideSchieberInvites(),`. */
export function provideSchieberInvites(): Provider {
  return {
    provide: APP_BOOTSTRAP_LISTENER,
    multi: true,
    useFactory: () => {
      const platformId = inject(PLATFORM_ID);
      const environmentInjector = inject(EnvironmentInjector);
      return () => {
        if (!isBrowser(platformId)) return;
        environmentInjector.get(SchieberInvitesService);
      };
    },
  };
}
