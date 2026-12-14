import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { LoadingController, ModalController } from '@ionic/angular';

import { ActivityService } from '@okr/activity-data-access';
import { AvatarService, UploadService } from '@okr/avatar-data-access';
import { newAvatarModel } from '@okr/avatar-util';
import { PersonalRelService } from '@okr/relationship-personal-rel-data-access';
import { WorkrelService } from '@okr/relationship-workrel-data-access';
import { FirestoreService } from '@okr/shared-data-access';
import { I18nService } from '@okr/shared-i18n';
import {
  AddressCollection,
  AddressDirectoryCollection,
  AddressDirectoryModel,
  AddressModel,
  CategoryCollection,
  CategoryListModel,
  OrgCollection,
  OrgModel,
  PersonalRelCollection,
  PersonalRelModel,
  PersonCollection,
  PersonModel,
  Roles,
  UserModel,
  WorkrelCollection,
  WorkrelModel,
} from '@okr/shared-models';
import { convertDateFormatToString, DateFormat, getSystemQuery, getTodayStr, mapWithConcurrency } from '@okr/shared-util-core';
import { AlertService } from '@okr/shared-util-angular';
import { AddressService } from '@okr/subject-address-data-access';
import { OrgService } from '@okr/subject-org-data-access';
import { PersonService } from '@okr/subject-person-data-access';
import {
  ExistingOrg,
  ExistingPerson,
  ImportNotes,
  appendImportNotes,
  buildDecisions,
  dedupeAddresses,
  missingAddresses,
  detachPhoto,
  fill,
  importNotesHeader,
  isVcardFile,
  normalizeName,
  parseVcards,
  resolveVcardImportCapability,
  splitVcardBlocks,
  toImportDraft,
  toPersonalRelType,
  vcardImportTexts,
  VcardImportDecision,
  VcardImportDraft,
  VcardImportTexts,
  VCARD_I18N_KEYS,
  VCARD_MIMETYPES,
  VcardI18n,
} from '@okr/vcard-util';

import { VcardImportReviewModal, VcardImportReviewResult } from './vcard-import-review.modal';

/** The category whose items are the tenant's address usages (see addresses.store.getUsages). */
const ADDRESS_USAGE_CATEGORY = 'address_usage';

/** Upload-modal title reused from AvatarService.saveAvatarPhoto. */
const AVATAR_UPLOAD_TITLE = '@avatar/data-access.document.upload.avatar.title';

/** What one commit run produced — the input of the closing summary. */
export interface VcardImportResult {
  imported: number;
  merged: number;
  skipped: number;
  failed: number;
  failures: string[];
}

/**
 * Rebuild the `ImportNotes` shape from a draft: `VcardImportDraft` keeps only the composed
 * notes TEXT, while `appendImportNotes` needs the header to recognise a block an earlier
 * import run already appended. The header comes from the util's own `importNotesHeader`,
 * the single definition of that format (§4.6) — never re-spelled here.
 */
function importNotesOf(draft: VcardImportDraft, importDateViewDate: string, headerTemplate: string): ImportNotes {
  return {
    text: draft.notes,
    header: importNotesHeader(draft.sourceFileName, importDateViewDate, headerTemplate),
    residualLineCount: 0,
    warnings: [],
  };
}

/**
 * Identity of a relationship edge for the §6.1 dedupe. Workrels are directed (person → org),
 * personal relations are not: "Jane is married to John" and the stored reverse edge are the
 * same relation, so the pair is sorted before it is compared.
 */
function edgeIdentity(subjectKey: string, objectKey: string, undirected: boolean): string {
  return undirected ? [subjectKey, objectKey].sort().join('|') : `${subjectKey}|${objectKey}`;
}

/** Every name a created/merged person should be findable under in the batch key map (§5.3, §5.4). */
function batchNamesOf(firstName: string, lastName: string, displayName: string): string[] {
  // buildDecisions compares relation names against `${firstName} ${lastName}`, so THAT is the
  // primary key. `displayName` is the card's FN and may be 'Doe, Jane' or 'Dr. Jane Doe' —
  // registered as well when it differs, so both spellings resolve.
  const names = [normalizeName(`${firstName} ${lastName}`), normalizeName(displayName)];
  return [...new Set(names.filter(Boolean))];
}

/** Split a free-form related name into first/last name — the last token is the last name. */
function splitPersonName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: '', lastName: parts[0] };
  return { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
}

/** Cards parsed between two UI yields while reading a large export (spec 1.159 §4.4). */
const READ_CHUNK = 200;

/** Person cards written at the same time (spec 1.159 §4.3). */
const COMMIT_CONCURRENCY = 4;

/**
 * Client orchestration of the vCard import (spec §7/§8): pick the files, parse them,
 * match them against the tenant, let the operator review, then write through the
 * existing domain services.
 *
 * It lives in `vcard-feature` and not in `person.store` on purpose: one card writes a
 * person, an org, addresses, an avatar, a workrel and a personal-rel, and `scope:person`
 * may not reach `scope:org` under the Nx module boundaries — `scope:vcard` has no
 * `depConstraints` entry and may.
 *
 * The commit is deliberately NOT atomic. Every decision runs in its own try/catch, a
 * failing card is named in the closing summary and the loop continues; a half-written
 * card is left in place rather than rolled back (a rollback would need the very
 * transactionality the batch does not have).
 */
@Injectable({ providedIn: 'root' })
export class VcardImportService {
  private readonly firestoreService = inject(FirestoreService);
  private readonly modalController = inject(ModalController);
  private readonly loadingController = inject(LoadingController);
  private readonly alertService = inject(AlertService);
  private readonly uploadService = inject(UploadService);
  private readonly avatarService = inject(AvatarService);
  private readonly personService = inject(PersonService);
  private readonly orgService = inject(OrgService);
  private readonly addressService = inject(AddressService);
  private readonly workrelService = inject(WorkrelService);
  private readonly personalRelService = inject(PersonalRelService);
  private readonly activityService = inject(ActivityService);
  private readonly i18n = inject(I18nService).translateAll(VCARD_I18N_KEYS) as VcardI18n;

  /**
   * The operator-visible strings the pure util modules need (spec §9). Resolved here and
   * threaded in as plain strings: `vcard-parser`, `vcard-import-mapping` and
   * `vcard-import-notes` must stay free of Angular and cannot inject `I18nService`.
   */
  private importTexts(): VcardImportTexts {
    return vcardImportTexts(this.i18n);
  }

  /** The import date rendered into the notes header, as ViewDate. */
  private readonly importDateViewDate = convertDateFormatToString(getTodayStr(DateFormat.StoreDate), DateFormat.StoreDate, DateFormat.ViewDate);

  /**
   * The one entry point a menu action calls: file dialog → parse → match → review → commit.
   * Resolves once the summary alert was acknowledged; every error is reported to the user.
   */
  public async importVcards(roles: Roles | undefined, tenantId: string, currentUser: UserModel | undefined): Promise<void> {
    if (!resolveVcardImportCapability(roles).allowed) {
      this.alertService.error(this.i18n.import_notAllowed());
      return;
    }

    // No await before this call: Safari's transient user activation does not survive a
    // microtask boundary, and the dialog would silently not open (see UploadService.pickFile).
    const picked = await this.uploadService.pickMultipleFiles(VCARD_MIMETYPES);
    if (picked.length === 0) return; // cancelled
    const files = picked.filter((f) => isVcardFile(f));
    // Files were picked but none of them is a vCard. Returning silently here is
    // indistinguishable from a cancel — the operator would think the dialog swallowed
    // their file, so say the same thing as for a file holding no card at all.
    if (files.length === 0) {
      this.alertService.error(this.i18n.import_noCards());
      return;
    }

    const { persons, orgs, usages } = await this.gatherTenantData(tenantId);
    const { drafts, skippedCards, fileWarnings } = await this.readFiles(files, tenantId, usages);
    if (drafts.length === 0) {
      this.alertService.error(this.i18n.import_noCards());
      return;
    }
    const decisions = buildDecisions(drafts, persons, orgs);

    const confirmed = await this.openReviewModal(decisions, skippedCards, fileWarnings);
    if (!confirmed) return;

    const loading = await this.loadingController.create({ message: this.progressMessage(0, confirmed.decisions.length) });
    await loading.present();
    let result: VcardImportResult;
    try {
      // one audit entry for the whole run, not one activity + comment per person/address/edge
      result = await this.activityService.duringBulkImport(() =>
        this.commit(confirmed.decisions, tenantId, currentUser, confirmed.importPhotos, (done, total) => {
          loading.message = this.progressMessage(done, total);
        }));
      void this.activityService.log('vcard', 'import', currentUser,
        JSON.stringify({ imported: result.imported, merged: result.merged, skipped: result.skipped, failed: result.failed }));
    } finally {
      await loading.dismiss();
    }

    const { imported, merged, skipped, failed } = result;
    const summary = fill(this.i18n.import_summary(), { imported, merged, skipped, failed });
    const message = result.failures.length > 0 ? `${summary}\n\n${result.failures.join('\n')}` : summary;
    await this.alertService.confirm(message);
  }

  /**
   * Parse the picked files into drafts without holding a 67 MB export twice (spec 1.159 §4.4):
   * each file is cut into card blocks and its text released; blocks are parsed in chunks of
   * `READ_CHUNK` with a macrotask in between, so the progress message moves and the tab is
   * not flagged as hung; every card's photo leaves the JS heap as a Blob right after parsing.
   */
  private async readFiles(files: File[], tenantId: string, usages: string[]): Promise<{ drafts: VcardImportDraft[]; skippedCards: number; fileWarnings: string[] }> {
    const texts = this.importTexts();
    const drafts: VcardImportDraft[] = [];
    const fileWarnings: string[] = [];
    let skippedCards = 0;
    const loading = await this.loadingController.create({ message: this.i18n.import_reading() });
    await loading.present();
    try {
      for (const file of files) {
        let blocks: string[] = splitVcardBlocks(await file.text());
        const total = blocks.length;
        for (let start = 0; start < total; start += READ_CHUNK) {
          for (const block of blocks.slice(start, start + READ_CHUNK)) {
            const parsed = parseVcards(block, file.name, texts);
            skippedCards += parsed.skippedCards;
            fileWarnings.push(...parsed.warnings);
            for (const card of parsed.cards) {
              drafts.push(detachPhoto(toImportDraft(card, tenantId, usages, this.importDateViewDate, texts)));
            }
          }
          loading.message = `${this.i18n.import_reading()} ${Math.min(start + READ_CHUNK, total)} / ${total}`;
          await new Promise((resolve) => setTimeout(resolve));
        }
        blocks = []; // release the file's card texts before the next file
      }
    } finally {
      await loading.dismiss();
    }
    return { drafts, skippedCards, fileWarnings: [...new Set(fileWarnings)] };
  }

  /**
   * The running `n / total` the spec asks for in §8.1. The `import.running` key carries no
   * placeholders today, so the counter is appended; should a bundle ever spell it with
   * `{done}`/`{total}`, that wording wins instead.
   */
  private progressMessage(done: number, total: number): string {
    const template = this.i18n.import_running();
    if (/\{(done|total)\}/.test(template)) return fill(template, { done, total });
    return `${template} ${done} / ${total}`;
  }

  /**
   * The tenant's persons, orgs and address usages. Every list query carries
   * `getSystemQuery(tenantId)`: the rules gate list reads on `tenants.hasAny(callerTenants())`,
   * so an unscoped query is rejected with "Missing or insufficient permissions".
   * `orderBy: 'none'` throughout — none of these collections is indexed on the default
   * `name` field for this filter combination, and the order is irrelevant here.
   *
   * Emails come from the `address-directory` projection, not from `addresses`: the
   * directory is the registered-visible read path and one document per parent, so a
   * tenant with n persons costs one query instead of n (privacy 1.19 §A4).
   */
  private async gatherTenantData(tenantId: string): Promise<{ persons: ExistingPerson[]; orgs: ExistingOrg[]; usages: string[] }> {
    const [personModels, orgModels, directory, categories] = await Promise.all([
      this.firestoreService.getDataOnce<PersonModel>(PersonCollection, getSystemQuery(tenantId), 'none'),
      this.firestoreService.getDataOnce<OrgModel>(OrgCollection, getSystemQuery(tenantId), 'none'),
      this.firestoreService.getDataOnce<AddressDirectoryModel>(AddressDirectoryCollection, getSystemQuery(tenantId), 'none'),
      this.firestoreService.getDataOnce<CategoryListModel>(CategoryCollection, getSystemQuery(tenantId), 'none'),
    ]);

    const emailsByParent = new Map<string, string[]>();
    const phonesByParent = new Map<string, string[]>();
    for (const entry of directory ?? []) {
      const emails = [entry.favEmail, ...(entry.entries ?? []).filter((e) => e.addressChannel === 'email').map((e) => e.email)];
      emailsByParent.set(entry.parentKey, [...new Set(emails.filter(Boolean))]);
      const phones = [entry.favPhone, ...(entry.entries ?? []).filter((e) => e.addressChannel === 'phone').map((e) => e.phone)];
      phonesByParent.set(entry.parentKey, [...new Set(phones.filter(Boolean))]);
    }

    const persons: ExistingPerson[] = (personModels ?? []).map((p) => ({
      okey: p.okey,
      firstName: p.firstName ?? '',
      lastName: p.lastName ?? '',
      emails: emailsByParent.get(`person.${p.okey}`) ?? [],
      phones: phonesByParent.get(`person.${p.okey}`) ?? [],
    }));
    const orgs: ExistingOrg[] = (orgModels ?? []).map((o) => ({ okey: o.okey, name: o.name ?? '' }));
    const usageCategory = (categories ?? []).find((c) => c.name === ADDRESS_USAGE_CATEGORY);
    const usages = (usageCategory?.items ?? []).map((item) => item.name);

    return { persons, orgs, usages };
  }

  private async openReviewModal(decisions: VcardImportDecision[], skippedCards: number, fileWarnings: string[]): Promise<VcardImportReviewResult | undefined> {
    const modal = await this.modalController.create({
      component: VcardImportReviewModal,
      componentProps: { decisions, skippedCards, fileWarnings },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<VcardImportReviewResult>();
    return role === 'confirm' ? data : undefined;
  }

  /**
   * Write the reviewed decisions in TWO passes (§5.4): every subject first, every edge
   * afterwards.
   *
   * Interleaving them was wrong. Apple and Google export a couple as two cards with mutual
   * `X-ABRELATEDNAMES`; card A names Beat, whose own card comes later in the file, so
   * `buildDecisions` cannot resolve him and the modal offers "Person «Beat» erstellen".
   * Ticking it created Beat while writing A's edges — and Beat's own card, two rows down,
   * created him a second time. Two records, no warning. With all subjects registered in
   * `batchPersonKeys`/`batchOrgKeys` before the first edge is written, A's relation
   * resolves to the Beat his own card created.
   *
   * Both passes are sequential and each card keeps its own try/catch, so one failure never
   * takes the run down; the progress counter runs across both passes.
   *
   * `currentUser` is passed to EVERY create, per-address and per-edge ones included, as for any
   * other write. The caller runs this inside `ActivityService.duringBulkImport`, which drops the
   * per-document activities and auto-comments those creates would write and logs one
   * `vcard/import` entry instead.
   *
   * Known rough edge, deliberately not solved here: each of those creates also fires a
   * confirmation toast, because `FirestoreService.createModel` shows one whenever a
   * `confirmMessage` is passed (firestore.service.ts:313) and the three services pass
   * `create_conf()` unconditionally — independently of `currentUser`, which gates only the debug
   * log and the comment document. A large file therefore stacks a lot of toasts over the loading
   * overlay. Suppressing them needs a `suppressConfirmToast` path through AddressService /
   * WorkrelService / PersonalRelService; batching via `FirestoreService.createModels` is NOT the
   * way, since `AddressService.create` also runs normalizeAddressValue, getAddressIndex and
   * demoteOtherFavorites, i.e. the one-favourite-per-channel invariant.
   */
  private async commit(
    decisions: VcardImportDecision[],
    tenantId: string,
    currentUser: UserModel | undefined,
    importPhotos: boolean,
    onProgress?: (done: number, total: number) => void,
  ): Promise<VcardImportResult> {
    // «Fotos importieren» off (spec 1.159 §4.2): no card writes an avatar, neither created nor merged
    if (!importPhotos) decisions = decisions.map((d) => ({ ...d, draft: { ...d.draft, photo: undefined } }));
    const result: VcardImportResult = { imported: 0, merged: 0, skipped: 0, failed: 0, failures: [] };
    // normalized name -> okey of the person/org this run created (or merged into).
    // buildDecisions leaves `relations[].personKey` empty for a name that only exists
    // later in the same file — this map is what closes that gap at commit time (§5.4).
    const batchPersonKeys = new Map<string, string>();
    const batchOrgKeys = new Map<string, string>();
    const edges = await this.gatherExistingEdges(tenantId);

    // What pass 2 has to do, collected by pass 1. `counted` records which tally this card
    // already incremented, so a card that fails on its EDGES is moved to `failed` instead
    // of being counted twice.
    const edgeWork: { decision: VcardImportDecision; key: string; counted: 'imported' | 'merged' }[] = [];
    // Upper bound: every card once in pass 1, plus every non-skipped person card in pass 2.
    const totalSteps = decisions.length + decisions.filter((d) => d.action !== 'skip' && d.draft.kind === 'person').length;
    let done = 0;

    // ---- pass 1: subjects (create or merge), addresses, avatar ----
    // Three phases (spec 1.159 §4.3). Orgs first and in order: later person cards resolve their
    // employer through `batchOrgKeys`. Then new persons, 4 at a time — they read the shared maps
    // but never depend on each other. Merges last and in order: a merge may target a person this
    // same file created (`duplicates[0].batchIndex`), which must exist by then.
    const keyOfCard = new Map<number, string>();
    const runCard = async (decision: VcardImportDecision, index: number): Promise<void> => {
      const draft = decision.draft;
      try {
        if (decision.action === 'skip') {
          result.skipped++;
          return;
        }
        const target = decision.duplicates[0];
        const batchKey = decision.action === 'merge' && target && !target.okey && target.batchIndex !== undefined
          ? keyOfCard.get(target.batchIndex) : undefined;
        const resolved = batchKey ? { ...decision, duplicates: [{ ...target, okey: batchKey }, ...decision.duplicates.slice(1)] } : decision;

        if (this.isMerge(resolved)) {
          const merged = await this.mergeInto(resolved, tenantId, currentUser);
          this.registerPerson(batchPersonKeys, merged.key, draft);
          keyOfCard.set(index, merged.key);
          if (merged.warning) result.failures.push(merged.warning);
          result.merged++;
          // §6.1: a merge refreshes the edges too — that is usually the point of re-importing
          // a phone export. `writeEmployment`/`writeRelations` dedupe against `edges`.
          edgeWork.push({ decision: resolved, key: merged.key, counted: 'merged' });
          return;
        }

        if (this.isOrgMerge(decision)) {
          const merged = await this.mergeIntoOrg(decision, tenantId, currentUser);
          batchOrgKeys.set(normalizeName(draft.org?.name ?? draft.displayName), merged.key);
          if (merged.warning) result.failures.push(merged.warning);
          result.merged++;
          return;
        }

        const key = await this.createSubject(draft, currentUser, batchOrgKeys);
        if (!key) throw new Error('create returned no key');
        if (draft.kind === 'org') batchOrgKeys.set(normalizeName(draft.org?.name ?? draft.displayName), key);
        else {
          this.registerPerson(batchPersonKeys, key, draft);
          keyOfCard.set(index, key);
        }

        await this.writeAddresses(draft.addresses, `${draft.kind}.${key}`, currentUser);
        const warning = await this.writeAvatar(draft, key, tenantId);
        if (warning) result.failures.push(warning);

        result.imported++;
        // `createAnyway` may target a person who already carries edges, so the same dedupe applies
        if (draft.kind === 'person') edgeWork.push({ decision, key, counted: 'imported' });
      } catch (e) {
        this.recordFailure(result, draft, e);
      } finally {
        onProgress?.(++done, totalSteps);
      }
    };

    const indexed = decisions.map((decision, index) => ({ decision, index }));
    const orgCards = indexed.filter(({ decision }) => decision.draft.kind === 'org');
    const personMerges = indexed.filter(({ decision }) => decision.draft.kind === 'person' && decision.action === 'merge');
    const newPersons = indexed.filter(({ decision }) => decision.draft.kind === 'person' && decision.action !== 'merge');
    for (const { decision, index } of orgCards) await runCard(decision, index);
    await mapWithConcurrency(newPersons, COMMIT_CONCURRENCY, ({ decision, index }) => runCard(decision, index));
    for (const { decision, index } of personMerges) await runCard(decision, index);

    // ---- pass 2: edges, now that every subject of this file exists and is registered ----
    for (const { decision, key, counted } of edgeWork) {
      const draft = decision.draft;
      try {
        await this.writeEmployment(decision, key, tenantId, batchOrgKeys, edges, currentUser);
        await this.writeRelations(decision, key, tenantId, batchPersonKeys, edges, currentUser);
      } catch (e) {
        // the subject itself is written and stays; only its edges failed (§8.2)
        result[counted]--;
        this.recordFailure(result, draft, e);
      } finally {
        onProgress?.(++done, totalSteps);
      }
    }

    return result;
  }

  /** One failed card: logged, counted, and named in the closing summary (§8.2). */
  private recordFailure(result: VcardImportResult, draft: VcardImportDraft, e: unknown): void {
    console.error('VcardImportService.commit failed for', draft.displayName, e);
    result.failed++;
    result.failures.push(`${draft.displayName} (${draft.sourceFileName}): ${e instanceof Error ? e.message : String(e)}`);
  }

  /**
   * Whether this decision really takes the merge path. Two cases look like a merge but are not:
   *
   * - an ORG card. `findDuplicates` matches on email, so an org sharing info@acme.ch with one of
   *   its people used to come back as a person duplicate and would then be written as a person
   *   (`person.<okey>` addresses, a dob vault doc). The matcher refuses that now; this is the
   *   second lock, because taking the wrong branch here corrupts silently.
   * - a duplicate that is only a BATCH SIBLING. buildDecisions folds each processed draft into the
   *   candidate pool with `okey: ''` (§5.4) so the same person twice in one file is recognised —
   *   but there is nothing to merge INTO yet, and the operator meant "this is that person".
   *   Creating it is the honest reading; the alternative wrote addresses under `parentKey: 'person.'`.
   */
  private isMerge(decision: VcardImportDecision): boolean {
    return decision.action === 'merge' && decision.draft.kind === 'person' && !!decision.duplicates[0]?.okey;
  }

  /**
   * The org counterpart (§5.2). Same batch-sibling caveat as {@link isMerge}: a duplicate the
   * matcher folded in from earlier in this very file has no okey yet, so it is created and
   * the second card resolves against `batchOrgKeys` instead.
   */
  private isOrgMerge(decision: VcardImportDecision): boolean {
    return decision.action === 'merge' && decision.draft.kind === 'org' && !!decision.orgDuplicates[0]?.okey;
  }

  /** Register a created/merged person under every spelling a later card might relate to it by. */
  private registerPerson(batchPersonKeys: Map<string, string>, key: string, draft: VcardImportDraft): void {
    if (!key) return;
    for (const name of batchNamesOf(draft.person?.firstName ?? '', draft.person?.lastName ?? '', draft.displayName)) {
      batchPersonKeys.set(name, key);
    }
  }

  /**
   * The `(subject, object)` pairs the tenant already carries, so §6.1's "edges are added only if
   * no Workrel/PersonalRel with the same subject/object pair exists" can be honoured without a
   * query per card. Both collections are read tenant-scoped and filtered in memory — neither is
   * indexed by subject/object key (same reason VcardExportService.gatherAvailability does it).
   * The set is mutated as the run creates edges, so one file cannot duplicate within itself.
   */
  private async gatherExistingEdges(tenantId: string): Promise<Set<string>> {
    const [workrels, personalRels] = await Promise.all([
      this.firestoreService.getDataOnce<WorkrelModel>(WorkrelCollection, getSystemQuery(tenantId), 'none'),
      this.firestoreService.getDataOnce<PersonalRelModel>(PersonalRelCollection, getSystemQuery(tenantId), 'none'),
    ]);
    const edges = new Set<string>();
    for (const w of workrels ?? []) edges.add(edgeIdentity(w.subjectKey, w.objectKey, false));
    for (const r of personalRels ?? []) edges.add(edgeIdentity(r.subjectKey, r.objectKey, true));
    return edges;
  }

  /**
   * Create the person (dob/dod go into the vault through PersonService) or the org, and put the
   * composed notes on it. `toImportDraft` composes `notes` for BOTH kinds and deliberately leaves
   * the assignment to its caller — dropping them on an org card would discard its NOTE and its
   * whole residual block, which D-8 forbids. Returns the new okey.
   */
  private async createSubject(
    draft: VcardImportDraft,
    currentUser: UserModel | undefined,
    batchOrgKeys: Map<string, string>,
  ): Promise<string | undefined> {
    if (draft.kind === 'org') {
      if (!draft.org) return undefined;
      // §5.4: the same organisation named on two cards of one file is ONE organisation.
      // `buildDecisions` marks the second card as a duplicate of an okey-less batch sibling,
      // so `isOrgMerge` (which needs a real okey) lets it fall through to here — reuse the key
      // this run already registered instead of writing a second OrgModel.
      const known = batchOrgKeys.get(normalizeName(draft.org.name ?? draft.displayName));
      if (known) return known;
      draft.org.notes = draft.notes;
      return this.orgService.create(draft.org, currentUser);
    }
    if (!draft.person) return undefined;
    draft.person.notes = draft.notes;
    // dob/dod are NEVER written as a hand-rolled address: PersonService puts them into the
    // addresses vault itself (privacy 1.19 Phase 4). ssn is never imported at all.
    return this.personService.create(draft.person, currentUser, { dob: draft.dob || undefined, dod: draft.dod || undefined });
  }

  private async writeAddresses(addresses: AddressModel[], parentKey: string, currentUser: UserModel | undefined): Promise<void> {
    for (const address of dedupeAddresses(addresses)) {
      address.parentKey = parentKey; // the PREFIXED form, 'person.<okey>' / 'org.<okey>'
      await this.addressService.create(address, currentUser);
    }
  }

  /**
   * Merge a duplicate: add only the addresses the existing person does not already carry,
   * fill an empty dob, set an avatar only when there is none, and append the import notes.
   * Never overwrites what is already there — an import is additive by definition.
   */
  private async mergeInto(decision: VcardImportDecision, tenantId: string, currentUser: UserModel | undefined): Promise<{ key: string; warning?: string }> {
    const draft = decision.draft;
    const existing = decision.duplicates[0];
    // `commit`/`isMerge` already keeps an okey-less batch sibling off this path; this is the
    // backstop, so any future caller reports the card as FAILED instead of writing addresses
    // and a dob vault doc under the non-existent parent `person.`.
    if (!existing?.okey) throw new Error('merge without an existing person');
    const parentKey = `person.${existing.okey}`;

    const current = await this.addMissingAddresses(draft, parentKey, tenantId, currentUser);

    // only fill an EMPTY dob — the vault value already there was entered deliberately
    if (draft.dob && !(current ?? []).some((a) => a.addressChannel === 'dob' && !!a.dob)) {
      await this.personService.syncSensitiveChannels(existing.okey, { dob: draft.dob }, currentUser);
    }

    const person = await firstValueFrom(this.personService.read(existing.okey));
    if (person) {
      person.notes = appendImportNotes(person.notes ?? '', importNotesOf(draft, this.importDateViewDate, this.i18n.import_notes_header()));
      // only fill an EMPTY nickname — never overwrite one entered in the app
      if (!person.nickname && draft.person?.nickname) person.nickname = draft.person.nickname;
      await this.personService.update(person, currentUser);
    }

    const avatar = await firstValueFrom(this.avatarService.read(parentKey));
    // a failed photo is surfaced to the summary exactly like on the create path, not swallowed
    const warning = avatar?.storagePath ? undefined : await this.writeAvatar(draft, existing.okey, tenantId);

    return { key: existing.okey, warning };
  }

  /**
   * The addresses of a merged subject: only the ones it does not already carry (§6.1),
   * never displacing an existing favorite. Returns the addresses that were already there,
   * which the person path still needs to decide about the `dob` vault entry.
   */
  private async addMissingAddresses(
    draft: VcardImportDraft,
    parentKey: string,
    tenantId: string,
    currentUser: UserModel | undefined,
  ): Promise<AddressModel[]> {
    const current = await this.firestoreService.getDataOnce<AddressModel>(
      AddressCollection,
      [...getSystemQuery(tenantId), { key: 'parentKey', operator: '==', value: parentKey }],
      'none',
    );
    for (const address of missingAddresses(current ?? [], draft.addresses)) {
      address.parentKey = parentKey;
      address.isFavorite = false; // never displace the existing favorite of a channel
      await this.addressService.create(address, currentUser);
    }
    return current ?? [];
  }

  /**
   * Merge an org card into the org the tenant already carries (§5.2): reuse its okey rather
   * than writing a second `OrgModel`, add the channels it lacks, append the import notes and
   * set the logo only when there is none. Identity is never touched — same rule as the person
   * path — and no vault channel is involved, an org has no `dob`.
   */
  private async mergeIntoOrg(decision: VcardImportDecision, tenantId: string, currentUser: UserModel | undefined): Promise<{ key: string; warning?: string }> {
    const draft = decision.draft;
    const existing = decision.orgDuplicates[0];
    if (!existing?.okey) throw new Error('merge without an existing org');
    const parentKey = `org.${existing.okey}`;

    await this.addMissingAddresses(draft, parentKey, tenantId, currentUser);

    const org = await firstValueFrom(this.orgService.read(existing.okey));
    if (org) {
      org.notes = appendImportNotes(org.notes ?? '', importNotesOf(draft, this.importDateViewDate, this.i18n.import_notes_header()));
      await this.orgService.update(org, currentUser);
    }

    const avatar = await firstValueFrom(this.avatarService.read(parentKey));
    const warning = avatar?.storagePath ? undefined : await this.writeAvatar(draft, existing.okey, tenantId);

    return { key: existing.okey, warning };
  }

  /**
   * Upload the inline PHOTO/LOGO and point the avatar doc at it. Has its own try/catch:
   * a photo that fails to decode or upload degrades the card to a warning, it never fails it.
   * Returns the warning text, or undefined on success/no photo.
   */
  private async writeAvatar(draft: VcardImportDraft, key: string, tenantId: string): Promise<string | undefined> {
    const blob = draft.photo;
    if (!blob) return undefined;
    try {
      const mime = blob.type || 'image/jpeg';
      const ext = mime.split('/')[1] === 'jpeg' ? 'jpg' : (mime.split('/')[1] ?? 'jpg');
      const avatar = newAvatarModel([tenantId], draft.kind, key, `vcard-import.${ext}`);
      const file = new File([blob], `vcard-import.${ext}`, { type: mime });
      const url = await this.uploadService.uploadFile(file, avatar.storagePath, AVATAR_UPLOAD_TITLE);
      if (!url) return fill(this.i18n.import_warning_photoFailed(), { name: draft.displayName });
      await this.avatarService.updateOrCreate(avatar);
      return undefined;
    } catch (e) {
      console.error('VcardImportService.writeAvatar failed for', draft.displayName, e);
      return fill(this.i18n.import_warning_photoFailed(), { name: draft.displayName });
    }
  }

  /**
   * Link the person to their employer. The org key is the operator's pick, else an org this
   * same batch created under that name, else a newly created org when the operator asked for
   * one — and otherwise the edge is skipped rather than guessed.
   */
  private async writeEmployment(
    decision: VcardImportDecision,
    personKey: string,
    tenantId: string,
    batchOrgKeys: Map<string, string>,
    edges: Set<string>,
    currentUser: UserModel | undefined,
  ): Promise<void> {
    const employment = decision.draft.employment;
    if (!employment) return;

    let orgKey = decision.employerKey || batchOrgKeys.get(normalizeName(employment.orgName)) || '';
    if (!orgKey && decision.createEmployer) {
      const org = new OrgModel(tenantId);
      org.name = employment.orgName;
      orgKey = (await this.orgService.create(org, currentUser)) ?? '';
      if (orgKey) batchOrgKeys.set(normalizeName(employment.orgName), orgKey);
    }
    if (!orgKey) return;

    // §6.1: never a second edge for a pair that already has one — a re-import refreshes, it does not stack
    const identity = edgeIdentity(personKey, orgKey, false);
    if (edges.has(identity)) return;
    edges.add(identity);

    const workrel = new WorkrelModel(tenantId);
    workrel.subjectKey = personKey;
    workrel.subjectModelType = 'person';
    workrel.subjectName1 = decision.draft.person?.lastName ?? '';
    workrel.subjectName2 = decision.draft.person?.firstName ?? '';
    workrel.objectKey = orgKey;
    workrel.objectName = employment.orgName;
    workrel.label = employment.title || employment.role;
    workrel.name = workrel.label || employment.department;
    await this.workrelService.create(workrel, currentUser);
  }

  /**
   * Link the person to the RELATED-NAMES of their card: the operator's pick, else a person
   * this same batch already created, else a person created now when the operator ticked
   * "create" — and otherwise the edge is skipped.
   */
  private async writeRelations(
    decision: VcardImportDecision,
    personKey: string,
    tenantId: string,
    batchPersonKeys: Map<string, string>,
    edges: Set<string>,
    currentUser: UserModel | undefined,
  ): Promise<void> {
    for (const relation of decision.relations) {
      const names = splitPersonName(relation.name);
      let objectKey = relation.personKey || batchPersonKeys.get(normalizeName(relation.name)) || '';
      if (!objectKey && relation.createPerson) {
        const person = new PersonModel(tenantId);
        person.firstName = names.firstName;
        person.lastName = names.lastName;
        objectKey = (await this.personService.create(person, currentUser)) ?? '';
        if (objectKey) {
          for (const name of batchNamesOf(names.firstName, names.lastName, relation.name)) {
            batchPersonKeys.set(name, objectKey);
          }
        }
      }
      if (!objectKey) continue;

      // §6.1, undirected: the stored reverse edge IS this relation, so it is not written again
      const identity = edgeIdentity(personKey, objectKey, true);
      if (edges.has(identity)) continue;
      edges.add(identity);

      const rel = new PersonalRelModel(tenantId);
      rel.subjectKey = personKey;
      rel.subjectFirstName = decision.draft.person?.firstName ?? '';
      rel.subjectLastName = decision.draft.person?.lastName ?? '';
      rel.objectKey = objectKey;
      rel.objectFirstName = names.firstName;
      rel.objectLastName = names.lastName;
      // §4.4: the decoded Apple kind is translated into the tenant's `personalrel_type`
      // vocabulary — the two lists barely overlap, and storing the Apple word directly left
      // the relation unrenderable. Everything the category has no word for becomes 'custom',
      // whose label IS what the screen shows: so keep the card's own wording there — the raw
      // label when nothing decoded, else the decoded kind ('assistant'), and nothing at all
      // when the category itself names the relation.
      rel.type = toPersonalRelType(relation.type);
      rel.label = rel.type === 'custom' ? relation.label || relation.type || '' : relation.label;
      await this.personalRelService.create(rel, currentUser);
    }
  }
}
