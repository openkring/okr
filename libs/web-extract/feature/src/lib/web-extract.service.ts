import { inject, Injectable } from '@angular/core';
import { LoadingController, ModalController } from '@ionic/angular';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { firstValueFrom } from 'rxjs';

import { ActivityService } from '@okr/activity-data-access';
import { AvatarService } from '@okr/avatar-data-access';
import { activeFirebaseApp } from '@okr/shared-config';
import { FirestoreService } from '@okr/shared-data-access';
import { AiConsentService } from '@okr/shared-feature';
import { I18nService, withoutAiI18nKey } from '@okr/shared-i18n';
import {
  AddressCollection, AddressDirectoryCollection, AddressDirectoryModel, AddressModel, MembershipCollection, MembershipModel,
  OrgCollection, OrgModel, PersonalRelCollection, PersonalRelModel, PersonCollection, PersonModel, PrivacyUsage, UserModel,
  WorkrelCollection, WorkrelModel,
} from '@okr/shared-models';
import { AlertService } from '@okr/shared-util-angular';
import { getModelAndKey, getSystemQuery } from '@okr/shared-util-core';
import { SubjectChange } from '@okr/subject-address-util';
import { ExistingPerson, fill } from '@okr/vcard-util';
import {
  buildReview, ExtractWebAddressRequest, ExtractWebAddressResponse, extractErrorKey, FetchWebImageRequest, FetchWebImageResponse, isEmptyReview, pairKey,
  personalPairKey, personsByName, ReviewSubject, StoredData, StoredDetail, WEB_EXTRACT_I18N_KEYS, WebExtractI18n, WebExtraction,
  WebExtractReview,
} from '@okr/web-extract-util';

import type { WebExtractReviewModal } from './web-extract-review.modal';
import { LoadImage, WebExtractSaveService } from './web-extract-save.service';

/** The function reads up to six pages and asks the language model; it may take three minutes. */
const EXTRACT_TIMEOUT_MS = 180_000;
const IMAGE_TIMEOUT_MS = 60_000;

/** «Daten extrahieren» on a web address (spec 1.230): read the website, compare, let the user choose, save. */
@Injectable({ providedIn: 'root' })
export class WebExtractService {
  private readonly aiConsentService = inject(AiConsentService);
  private readonly firestoreService = inject(FirestoreService);
  private readonly avatarService = inject(AvatarService);
  private readonly activityService = inject(ActivityService);
  private readonly saveService = inject(WebExtractSaveService);
  private readonly alertService = inject(AlertService);
  private readonly modalController = inject(ModalController);
  private readonly loadingController = inject(LoadingController);
  private readonly i18nService = inject(I18nService);
  private readonly i18n = this.i18nService.translateAll(WEB_EXTRACT_I18N_KEYS) as WebExtractI18n;

  /** @returns what was saved on the person or organisation itself, so an open edit form can take it over */
  public async run(address: AddressModel, tenantId: string, currentUser: UserModel | undefined): Promise<SubjectChange> {
    // this service is created on the first click: wait until its texts are there
    const reading = await firstValueFrom(this.i18nService.translate(WEB_EXTRACT_I18N_KEYS.reading));

    const aiAllowed = await this.aiConsentService.ensure();

    let found: { review: WebExtractReview; subject: ReviewSubject; stored: StoredData; signatures: Record<string, string>; withoutAi: boolean };
    try {
      found = await this.withLoading(reading, async () => {
        const extraction = await this.call<ExtractWebAddressRequest, ExtractWebAddressResponse>('extractWebAddress', { addressKey: address.okey }, EXTRACT_TIMEOUT_MS);
        const { subject, stored } = await this.readStored(address, extraction, tenantId);
        return { review: buildReview(extraction, subject, stored), subject, stored, signatures: extraction.imageSignatures, withoutAi: extraction.withoutAi === true };
      });
    } catch (e) {
      console.error('WebExtractService.run: reading failed', e);
      await this.alertService.confirm(this.i18n[extractErrorKey(e)]());
      return {};
    }
    if (isEmptyReview(found.review)) {
      // read without the assistant, "nothing found" may only mean that it was off: the note says so
      const note = found.withoutAi ? `${await this.i18nService.translateOnce(withoutAiI18nKey(aiAllowed))} ` : '';
      await this.alertService.confirm(`${note}${this.i18n.empty()}`);
      return {};
    }

    const loadImage = this.imageLoader(address.okey, found.signatures);
    const review = await this.openReview({ review: found.review, subject: found.subject, stored: found.stored, withoutAi: found.withoutAi, aiAllowed }, loadImage);
    if (!review) return {};

    try {
      const result = await this.withLoading(this.i18n.saving(), () => this.activityService.duringBulkImport(() =>
        this.saveService.save({ review, subject: found.subject, address, tenantId, currentUser, loadImage })));
      void this.activityService.log('web-extract', 'import', currentUser,
        JSON.stringify({ parentKey: address.parentKey, saved: result.saved, failed: result.failures.length }));
      const saved = fill(this.i18n.result_saved(), { count: result.saved });
      await this.alertService.confirm(result.failures.length === 0 ? saved
        : `${saved} ${this.i18n.result_failed()} ${result.failures.join(' · ')}`);
      return result.change;
    } catch (e) {
      // only the comparison with the server before the first write gets here: nothing was saved
      console.error('WebExtractService.run: saving failed', e);
      await this.alertService.confirm(this.i18n.result_nothing());
      return {};
    }
  }

  private async call<Req, Res>(name: string, request: Req, timeout: number): Promise<Res> {
    const fn = httpsCallable<Req, Res>(getFunctions(activeFirebaseApp(), 'europe-west6'), name, { timeout });
    return (await fn(request)).data;
  }

  private async withLoading<T>(message: string, work: () => Promise<T>): Promise<T> {
    const loading = await this.loadingController.create({ message });
    await loading.present();
    try {
      return await work();
    } finally {
      await loading.dismiss();
    }
  }

  private async openReview(found: { review: WebExtractReview; subject: ReviewSubject; stored: StoredData; withoutAi: boolean; aiAllowed: boolean }, loadImage: LoadImage): Promise<WebExtractReview | undefined> {
    const { WebExtractReviewModal } = await import('./web-extract-review.modal');
    const modal = await this.modalController.create({
      component: WebExtractReviewModal,
      cssClass: 'modal-wide',
      componentProps: { ...found, loadImage } satisfies Partial<Record<keyof WebExtractReviewModal, unknown>>,
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<WebExtractReview>();
    return role === 'confirm' ? data : undefined;
  }

  /** The browser cannot read pictures of other websites, the function can. Each one is loaded once, for preview and upload. */
  private imageLoader(addressKey: string, signatures: Record<string, string>): LoadImage {
    const loaded = new Map<string, Promise<File | undefined>>();
    const load = async (imageUrl: string): Promise<File | undefined> => {
      try {
        const { mimeType, base64 } = await this.call<FetchWebImageRequest, FetchWebImageResponse>('fetchWebImage',
          { addressKey, imageUrl, signature: signatures[imageUrl] ?? '' }, IMAGE_TIMEOUT_MS);
        return new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], 'website', { type: mimeType });
      } catch (e) {
        console.warn('WebExtractService: could not load the picture', e);
        return undefined;
      }
    };
    return async (imageUrls) => {
      for (const url of imageUrls) {
        const pending = loaded.get(url) ?? load(url);
        loaded.set(url, pending);
        const image = await pending;
        if (image) return image;
      }
      return undefined;
    };
  }

  /* ---------------------------------------------------------------- what is stored */

  /**
   * The tenant's data the website is compared with. Every read is strict: a denied or failed one must not look like an
   * empty collection, or everything would be proposed as new.
   */
  private async readStored(address: AddressModel, extraction: WebExtraction, tenantId: string): Promise<{ subject: ReviewSubject; stored: StoredData }> {
    const query = getSystemQuery(tenantId);
    const [personModels, orgs, directory, workrels, memberships, personalRels] = await Promise.all([
      this.firestoreService.getDataOnceStrict<PersonModel>(PersonCollection, query),
      this.firestoreService.getDataOnceStrict<OrgModel>(OrgCollection, query),
      this.firestoreService.getDataOnceStrict<AddressDirectoryModel>(AddressDirectoryCollection, query),
      this.firestoreService.getDataOnceStrict<WorkrelModel>(WorkrelCollection, query),
      this.firestoreService.getDataOnceStrict<MembershipModel>(MembershipCollection, query),
      this.firestoreService.getDataOnceStrict<PersonalRelModel>(PersonalRelCollection, query),
    ]);
    const persons = toExistingPersons(personModels, directory);
    const byKey = new Map(personModels.map((p) => [p.okey, p]));

    const namesakes = new Set(extraction.persons.flatMap((found) => personsByName(found, persons).map((p) => p.okey)));
    const details: Record<string, StoredDetail> = {};
    await Promise.all([...namesakes].map(async (key) => {
      details[key] = await this.readDetail('person', key, byKey.get(key), tenantId);
    }));

    const stored: StoredData = {
      persons, details,
      orgs: orgs.map((o) => ({ okey: o.okey, name: o.name ?? '' })),
      work: new Set(workrels.map((w) => pairKey(w.subjectKey, w.objectKey))),
      memberships: new Set(memberships.map((m) => pairKey(m.memberKey, m.orgKey))),
      personal: new Set(personalRels.map((r) => personalPairKey(r.subjectKey, r.objectKey))),
      defaultOrgKey: tenantId,
    };

    const [kind, key] = getModelAndKey(address.parentKey);
    if (kind === 'person') {
      const person = byKey.get(key);
      if (!person) throw new Error(`person ${key} not found`);
      const name = `${person.firstName} ${person.lastName}`.trim();
      return { stored, subject: { ...await this.readDetail('person', key, person, tenantId), kind, key, name, orgType: '', url: address.url } };
    }
    const org = orgs.find((o) => o.okey === key);
    if (kind !== 'org' || !org) throw new Error(`organisation ${key} not found`);
    return { stored, subject: { ...await this.readDetail('org', key, org, tenantId), kind, key, name: org.name, orgType: org.type ?? '', url: address.url } };
  }

  private async readDetail(kind: 'person' | 'org', key: string, model: PersonModel | OrgModel | undefined, tenantId: string): Promise<StoredDetail> {
    const parentKey = `${kind}.${key}`;
    const [addresses, avatar] = await Promise.all([
      this.firestoreService.getDataOnceStrict<AddressModel>(AddressCollection,
        [...getSystemQuery(tenantId), { key: 'parentKey', operator: '==', value: parentKey }]),
      firstValueFrom(this.avatarService.read(parentKey)),
    ]);
    const allowsImages = kind === 'org' || ((model as PersonModel | undefined)?.usageImages ?? PrivacyUsage.Public) === PrivacyUsage.Public;
    return {
      addresses,
      date: kind === 'person' ? (addresses.find((a) => a.addressChannel === 'dob')?.dob ?? '') : ((model as OrgModel | undefined)?.dateOfFoundation ?? ''),
      notes: model?.notes ?? '',
      mayHaveImage: !avatar?.storagePath && allowsImages,
    };
  }
}

/** Emails and phones come from the address directory: one document per person instead of one query each. */
function toExistingPersons(persons: PersonModel[], directory: AddressDirectoryModel[]): ExistingPerson[] {
  const byParent = new Map(directory.map((d) => [d.parentKey, d]));
  const values = (person: PersonModel, channel: 'email' | 'phone'): string[] => {
    const entry = byParent.get(`person.${person.okey}`);
    const favorite = channel === 'email' ? entry?.favEmail : entry?.favPhone;
    const others = (entry?.entries ?? []).filter((e) => e.addressChannel === channel).map((e) => e[channel]);
    return [...new Set([favorite, ...others].filter((v): v is string => !!v))];
  };
  return persons.map((p) => ({
    okey: p.okey, firstName: p.firstName ?? '', lastName: p.lastName ?? '', emails: values(p, 'email'), phones: values(p, 'phone'),
  }));
}
