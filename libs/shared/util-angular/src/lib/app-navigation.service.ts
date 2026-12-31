import { Injectable, inject } from "@angular/core";
import { Router } from "@angular/router";
import { MenuController, ModalController } from "@ionic/angular";

import { getDeepLinkPath } from "@okr/shared-util-core";

import { isInSplitPane } from "./html.util";
import { dismissOverlay } from "./overlay.util";

/** The profile page (feature block `profile`); the main menu entry leads to the same url. */
export const PROFILE_URL = '/person/profile';
 
@Injectable({ 
  providedIn: "root" 
})
export class AppNavigationService {
  private readonly menuController = inject(MenuController);
  private readonly modalController = inject(ModalController);
  private readonly router = inject(Router);
  private history: string[] = [];

  public dismissModal(): void {
    void dismissOverlay(this.modalController, null, 'cancel');
  }
 
  // only suited for pages.
  // for modals, use dismissModal() instead.
  public back(): void {
    this.popLink();
    if (this.history.length > 0) {
      this.router.navigateByUrl(this.history[this.history.length - 1]);
    } else {
      // '/' resolves to the tenant's app-config.rootUrl (rootUrlGuard in every app.routes.ts).
      this.router.navigateByUrl('/');
    }
  }

  /**
   * Enter the app at the route carried by a deep link (Universal Link on iOS,
   * App Link on Android, or the custom scheme).
   *
   * The URL is reduced to a relative in-app path first, so a link from a foreign
   * origin can only ever select a route — never send the app somewhere else. An
   * unusable or excluded link is ignored and the app stays where it is.
   *
   * Any open modal is dismissed first: a deep link arriving while the user has an
   * editor open would otherwise navigate the page underneath the overlay, leaving
   * a modal that belongs to a screen that is no longer there.
   *
   * @param rawUrl the URL handed over by the OS (Capacitor `appUrlOpen` /
   *        `App.getLaunchUrl()`)
   * @returns `true` when a navigation was started
   */
  public async navigateToDeepLink(rawUrl: string | undefined | null): Promise<boolean> {
    const path = getDeepLinkPath(rawUrl);
    if (!path) return false;

    await dismissOverlay(this.modalController, null, 'cancel');
    this.resetLinkHistory(path);
    return this.router.navigateByUrl(path);
  }

  /**
   * The avatar in the toolbar was tapped: open the same profile page as the main menu does.
   * The page's close button returns to where the user was. The avatar also sits in the header
   * of the side menu, which would otherwise stay open on top of the page on a small screen.
   */
  public async openProfile(): Promise<void> {
    const from = this.router.url;
    if (from.split(/[?#]/)[0] !== PROFILE_URL) {
      this.resetLinkHistory(from);
      this.pushLink(PROFILE_URL);
      await this.router.navigateByUrl(PROFILE_URL);
    }
    if (!isInSplitPane()) await this.menuController.close('main');
  }

  public pushLink(url: string): void {
    this.history.push(url);
  }

  private popLink(): void {
    this.history.pop();
  }

  public resetLinkHistory(url?: string): void {
    this.history = [];
    if (url) this.history.push(url);
  }

  public getLinkHistory(): string[] { 
    return this.history;
  }

  public logLinkHistory(): void {
    console.log('Link history:', this.history);
  }
}