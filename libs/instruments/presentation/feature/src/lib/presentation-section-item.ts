import { Component, computed, inject, input } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { catchError, map, Observable, of } from 'rxjs';

import { SectionModel, UserModel } from '@okr/shared-models';
import { hasRole } from '@okr/shared-util-core';

import { SectionService } from '@okr/cms-section-data-access';
import { SectionDispatcher } from '@okr/cms-section-feature';
import { PresentationI18n } from '@okr/instruments-presentation-util';

/**
 * Whether the section may be shown to this user — the same gate the CMS page hosts apply
 * (content/blog/dashboard/files page): archived never, a draft only to content admins.
 */
export function isSectionShowable(section: SectionModel, currentUser: UserModel | undefined): boolean {
  if (section.isArchived) return false;
  return section.state === 'published' || hasRole('contentAdmin', currentUser);
}

/** What the read of the section came to: still loading, the section, or nothing to show. */
type SectionLoad = { state: 'loading' } | { state: 'ready'; section: SectionModel } | { state: 'unavailable' };

/**
 * The content of a `section` item on the canvas: reads the CMS section by its key and renders it read-only
 * through the `SectionDispatcher`. A section that is gone, not readable for the user (rules) or fails to load
 * shows the placeholder `i18n.contentUnavailable` instead — the presentation itself keeps working. A draft
 * section is shown to content admins only, an archived one to nobody (`isSectionShowable`).
 *
 * Only the lazily routed editor (and later the player) import this component; the `@okr/cms-section-feature`
 * barrel it binds is in every app's start bundle anyway (dashboard), so the static import adds nothing eager.
 */
@Component({
  selector: 'okr-presentation-section-item',
  standalone: true,
  imports: [SectionDispatcher],
  styles: [`
    :host { display: block; width: 100%; height: 100%; overflow: hidden; }
    .placeholder { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;
                   color: var(--ion-color-medium); border: 1px dashed var(--ion-color-medium); font-size: 20px; }
  `],
  template: `
    @if (section(); as section) {
      <okr-section-dispatcher [section]="section" [currentUser]="currentUser()" [editMode]="false" />
    } @else if (sectionLoad.value()?.state === 'unavailable' || sectionLoad.error()) {
      <div class="placeholder">{{ i18n().contentUnavailable() }}</div>
    }
  `,
})
export class PresentationSectionItem {
  private readonly sectionService = inject(SectionService);

  public readonly sectionKey = input.required<string>();
  public readonly i18n = input.required<PresentationI18n>();
  public readonly currentUser = input<UserModel | undefined>();

  protected readonly sectionLoad = rxResource<SectionLoad, { key: string; currentUser: UserModel | undefined }>({
    params: () => ({ key: this.sectionKey(), currentUser: this.currentUser() }),
    stream: ({ params }): Observable<SectionLoad> => {
      const { key, currentUser } = params;
      if (!key) return of({ state: 'unavailable' });
      return this.sectionService.read(key).pipe(
        map((section): SectionLoad =>
          section && isSectionShowable(section, currentUser) ? { state: 'ready', section } : { state: 'unavailable' }),
        catchError((error: unknown) => {
          console.warn(`PresentationSectionItem: section ${key} is not available`, error);
          return of<SectionLoad>({ state: 'unavailable' });
        }),
      );
    },
  });

  protected readonly section = computed<SectionModel | undefined>(() => {
    const load = this.sectionLoad.value();
    return load?.state === 'ready' ? load.section : undefined;
  });
}
