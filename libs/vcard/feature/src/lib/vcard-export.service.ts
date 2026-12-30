import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { ModalController } from '@ionic/angular';

import { StepUpRunner } from '@okr/auth-feature';
import { AvatarService } from '@okr/avatar-data-access';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import { AlertService } from '@okr/shared-util-angular';
import {
  AddressCollection,
  AddressModel,
  PersonalRelCollection,
  PersonalRelModel,
  Roles,
  WorkrelCollection,
  WorkrelModel,
} from '@okr/shared-models';
import { getSystemQuery, residenceStatus } from '@okr/shared-util-core';
import {
  ExportScope,
  resolveVcardCapability,
  ScopeAvailability,
  VcardChannelType,
  VcardExportRequest,
  VcardExportResponse,
  VcardI18n,
  VCARD_I18N_KEYS,
  VcardTargetKind,
} from '@okr/vcard-util';

import { downloadVcfResponse } from './download.util';
import { VcardExportScopeModal } from './vcard-export-scope.modal';
import { activeFirebaseApp } from '@okr/shared-config';

const REGION = 'europe-west6';
const CHANNEL_ORDER: VcardChannelType[] = ['phone', 'email', 'postal', 'web'];

/** Minimal info a caller passes about the export target. */
export interface VcardExportTarget {
  okey: string;
  displayName: string;
}

function mapChannel(addressChannel: string | undefined): VcardChannelType | undefined {
  switch (addressChannel) {
    case 'email':
    case 'phone':
    case 'postal':
    case 'web':
      return addressChannel;
    default:
      return undefined;
  }
}

function channelHasValue(a: AddressModel, channel: VcardChannelType): boolean {
  switch (channel) {
    case 'email':
      return !!a.email;
    case 'phone':
      return !!a.phone;
    case 'web':
      return !!a.url;
    case 'postal':
      return !!(a.streetName || a.city || a.zipCode);
  }
}

/**
 * Client orchestration for the vCard export (spec §6/§8). The single method
 * person/org stores call: resolves the caller's capability, (tier 2) gathers data
 * availability and opens the scope modal, invokes the `vcardExport` callable and
 * triggers the `.vcf` download. Scope is re-enforced server-side regardless.
 */
@Injectable({ providedIn: 'root' })
export class VcardExportService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly avatarService = inject(AvatarService);
  private readonly modalController = inject(ModalController);
  private readonly alertService = inject(AlertService);
  private readonly stepUp = inject(StepUpRunner);
  private readonly i18n = inject(I18nService).translateAll(VCARD_I18N_KEYS) as VcardI18n;
  private readonly functions = getFunctions(activeFirebaseApp(), REGION);

  public async exportSingle(target: VcardExportTarget, kind: VcardTargetKind, roles: Roles | undefined, tenantId: string): Promise<void> {
    const cap = resolveVcardCapability(roles, 1);
    if (!cap.allowed) {
      this.alertService.error(this.i18n.not_allowed());
      return;
    }

    let scope: ExportScope;
    if (cap.promptForScope) {
      const availability = await this.gatherAvailability(target, kind, tenantId);
      const chosen = await this.openScopeModal(availability, kind);
      if (!chosen) return; // cancelled
      scope = chosen;
    } else {
      // tier 1: favorites of every channel — the callable forces favorites-only anyway
      scope = { identity: true, addresses: [...CHANNEL_ORDER], birthday: false, photo: false, workRels: false, personalRels: false, orgLinks: false };
    }

    try {
      const fn = httpsCallable<VcardExportRequest, VcardExportResponse>(this.functions, 'vcardExport');
      // the server asks for a fresh sign-in when a call exports more than one contact
      const res = await this.stepUp.run(() => fn({ tenantId, targetIds: [target.okey], targetKind: kind, scope }));
      if (!res) return; // cancelled
      if (await downloadVcfResponse(res.data) === false) return;
      await this.alertService.showToast(this.i18n.export_conf());
    } catch (e) {
      console.error('VcardExportService.exportSingle failed', e);
      this.alertService.error(this.i18n.export_error());
    }
  }

  private async gatherAvailability(target: VcardExportTarget, kind: VcardTargetKind, tenantId: string): Promise<ScopeAvailability> {
    // Every list query must be tenant-scoped: the Firestore rules gate list reads on
    // `tenants.hasAny(callerTenants())`, so a query without the tenant filter is rejected
    // with "Missing or insufficient permissions". The `addresses` collection is indexed on
    // `tenants, isArchived, parentKey`, so it can be filtered server-side; `workrels` and
    // `personal-rels` are not indexed by subject/object key, so — like WorkrelService /
    // PersonalRelService — we read the tenant-scoped list and filter in memory by key.
    const subjectKey = `${kind}.${target.okey}`;
    const [addresses, avatarPath, workrels, personalRels] = await Promise.all([
      this.firestoreService.getDataOnce<AddressModel>(AddressCollection, [...getSystemQuery(tenantId), { key: 'parentKey', operator: '==', value: subjectKey }], 'none'),
      firstValueFrom(this.avatarService.getRelStorageUrl(subjectKey)),
      this.firestoreService.getDataOnce<WorkrelModel>(WorkrelCollection, getSystemQuery(tenantId)),
      kind === 'person'
        ? this.firestoreService.getDataOnce<PersonalRelModel>(PersonalRelCollection, getSystemQuery(tenantId))
        : Promise.resolve<PersonalRelModel[]>([]),
    ]);

    const channelSet = new Set<VcardChannelType>();
    for (const a of addresses ?? []) {
      const c = mapChannel(a.addressChannel);
      // a past or future residence is not exported (spec 1.164 §7.3), so it is no data to offer either
      if (c === 'postal' && residenceStatus(a) !== 'current') continue;
      if (c && channelHasValue(a, c)) channelSet.add(c);
    }

    const hasWorkRels = kind === 'person'
      ? (workrels ?? []).some((w) => w.subjectKey === target.okey)
      : (workrels ?? []).some((w) => w.objectKey === target.okey);
    const hasPersonalRels = kind === 'person'
      && (personalRels ?? []).some((r) => r.subjectKey === target.okey || r.objectKey === target.okey);

    return {
      addresses: CHANNEL_ORDER.filter((c) => channelSet.has(c)),
      // dob presence from the vault channel doc in the same result set — the replicated
      // person.dateOfBirth is being phased out (privacy 1.19 Phase 4)
      birthday: kind === 'person' && (addresses ?? []).some((a) => a.addressChannel === 'dob' && !!a.dob),
      photo: !!avatarPath,
      workRels: hasWorkRels,
      personalRels: hasPersonalRels,
      orgLinks: false,
    };
  }

  private async openScopeModal(availability: ScopeAvailability, kind: VcardTargetKind): Promise<ExportScope | undefined> {
    const modal = await this.modalController.create({
      component: VcardExportScopeModal,
      componentProps: { availability, kind },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<ExportScope>();
    return role === 'confirm' ? data : undefined;
  }
}
