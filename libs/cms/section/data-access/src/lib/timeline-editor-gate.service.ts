import { Injectable } from '@angular/core';

import { ArticleBlocksGate } from './article-blocks-gate.service';

/**
 * The first version in which every app can read the new fields of a timeline section (spec 1.211 §8, release A).
 * undefined = not released yet, the gate is closed. The gate opens once `minVersion` reaches it (release B).
 */
export const TIMELINE_EDITOR_MIN_VERSION: string | undefined = undefined;

/** The apps that may open the Zeitstrahl editor before `minVersion` reaches TIMELINE_EDITOR_MIN_VERSION: kring tests it on its own data first. */
export const TIMELINE_EDITOR_EARLY_APPS: readonly string[] = ['kring'];

/**
 * Whether the Zeitstrahl block editor may be opened: the same gate as for the article and people editors (`app-version.minVersion`,
 * trial mode in development builds), with its own version. `undefined` is closed, never open (the base class answers false without reading).
 */
@Injectable({ providedIn: 'root' })
export class TimelineEditorGate extends ArticleBlocksGate {
  protected override readonly needed: string | undefined = TIMELINE_EDITOR_MIN_VERSION;

  protected override earlyApps(): readonly string[] {
    return TIMELINE_EDITOR_EARLY_APPS;
  }
}
