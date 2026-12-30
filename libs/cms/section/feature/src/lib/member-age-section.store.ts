import { computed, inject } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withMethods, withProps, withState } from '@ngrx/signals';
import { of } from 'rxjs';

import { MemberAgeConfig } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { AppStore } from '@okr/shared-feature';

import { MembershipService } from '@okr/relationship-membership-data-access';
import { getTodayStr } from '@okr/shared-util-core';
import { SECTION_I18N_KEYS } from '@okr/cms-section-util';
import { AgeRow, buildAgeRows } from './member-age-section.util';

export { buildAgeRows, AgeRow };

type MemberAgeSectionState = { orgId: string; sortOrder: 'asc' | 'desc' };
const initialState: MemberAgeSectionState = { orgId: '', sortOrder: 'asc' };

export const MemberAgeSectionStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    membershipService: inject(MembershipService),
    i18n: inject(I18nService).translateAll(SECTION_I18N_KEYS)
  })),
  withProps((store) => ({
    membershipsResource: rxResource({
      // gate on currentUser: the memberships collection requires an authenticated tenant user (tenantRead).
      // Firing before auth is restored (notably mobile Safari) yields "Missing or insufficient permissions".
      params: () => ({ orgId: store.orgId(), currentUser: store.appStore.currentUser() }),
      stream: ({ params }) => {
        if (!params.currentUser || !params.orgId) return of([]);
        // Member age stats are person-only (age is a person attribute); orgId is the
        // containing ORG, never a group — hence the explicit 'org' filter. Orgs and groups
        // share one key namespace (an org may have an implicit same-key group, e.g. org
        // `scs` + group `scs` "Ganzer Verein"), so a bare key match would add the group's
        // memberships on top and count those members twice.
        return store.membershipService.listMembersOfOrg(params.orgId, 'org');
      },
    }),
  })),

  withComputed((store) => ({
    isLoading: computed(() => store.membershipsResource.isLoading()),
    rows: computed(() => {
      const all = buildAgeRows(
        store.membershipsResource.value() ?? [],
        getTodayStr()
      );
      if (store.sortOrder() !== 'desc' || all.length === 0) return all;
      const total = all[all.length - 1];
      return [...all.slice(0, -1).reverse(), total]; // reverse age buckets, keep Total last
    }),
  })),

  withMethods((store) => ({
    setConfig(config: MemberAgeConfig | undefined): void {
      patchState(store, { orgId: config?.orgId ?? '', sortOrder: config?.sortOrder ?? 'asc' });
    },
  }))
);
