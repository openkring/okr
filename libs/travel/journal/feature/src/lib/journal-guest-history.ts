import { Location } from '@angular/common';
import { inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, NavigationStart, Router } from '@angular/router';

import { guestPageDepth } from '@okr/travel-journal-util';

/** The key in the state of a history entry; the browser keeps it over back, forward and a reload. */
const DEPTH = 'guestPageDepth';

/**
 * The way from a footprint, a page or the album back to the overview (spec 1.243). Each such entry in the browser's history carries how many steps
 * back the overview lies, however it was opened (list, link, button, image). Create it in an injection context.
 */
export class JournalGuestHistory {
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private from?: { url: string; depth: number | undefined };

  public constructor() {
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        // back and forward bring their own state; a replaced entry adds no step
        const isNewEntry = event.navigationTrigger === 'imperative' && !this.router.currentNavigation()?.extras.replaceUrl;
        this.from = isNewEntry ? { url: this.router.url, depth: this.depth() } : undefined;
      } else if (event instanceof NavigationEnd && this.from) {
        const depth = guestPageDepth(this.from.url, this.from.depth, event.urlAfterRedirects);
        if (depth !== undefined) this.location.replaceState(this.location.path(true), '', { ...this.state(), [DEPTH]: depth });
      }
    });
  }

  /** Back to the overview where it lies in the history; after a direct call it takes the place of what was open. */
  public toOverview(guestPath: string): void {
    const depth = this.depth();
    if (depth) this.location.historyGo(-depth);
    else void this.router.navigateByUrl(guestPath, { replaceUrl: true });
  }

  private state(): Record<string, unknown> {
    return (this.location.getState() ?? {}) as Record<string, unknown>;
  }

  private depth(): number | undefined {
    const depth = this.state()[DEPTH];
    return typeof depth === 'number' ? depth : undefined;
  }
}
