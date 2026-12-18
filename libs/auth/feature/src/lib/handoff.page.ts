import { Component, inject } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';

import { navigateByUrl } from '@okr/shared-util-angular';
import { AuthService } from '@okr/auth-data-access';
import { readHandoffCode } from '@okr/auth-util';

/**
 * Headless page for /auth/handoff#code=… (2026-12-18): another tenant's app switcher opened this app
 * with a one-time code. The code leaves the address bar first (history, screenshots, a shared link),
 * then it is redeemed. On success the app opens at '/', where rootUrlGuard picks the start page
 * once config and user have loaded; otherwise at the normal login.
 */
@Component({
  selector: 'okr-handoff-page',
  standalone: true,
  template: '',
})
export class HandoffPage {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly authService = inject(AuthService);

  constructor() {
    void this.handoff();
  }

  private async handoff(): Promise<void> {
    // the router keeps the fragment in its snapshot; the address bar is the fallback
    const code = readHandoffCode(this.route.snapshot.fragment ?? globalThis.location?.hash);
    globalThis.history?.replaceState(globalThis.history.state, '', globalThis.location.pathname);
    const signedIn = code ? await this.authService.loginWithHandoff(code) : false;
    await navigateByUrl(this.router, signedIn ? '/' : '/auth/login');
  }
}
