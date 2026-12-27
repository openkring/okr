import { computed, effect, inject, signal, untracked } from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { patchState, signalStore, withComputed, withHooks, withMethods, withProps, withState } from '@ngrx/signals';
import { collection, doc } from 'firebase/firestore';
import { catchError, combineLatest, concat, filter, fromEvent, map, merge, Observable, of, switchMap, timer } from 'rxjs';

import { ContractDocumentService, ContractGeneratorService } from '@okr/business-contract-data-access';
import {
  answersFor, areSameAnswers, attemptFor, callWithRetry, canLeaveStep, changeAnswers, changeRecipient, changeStandard, CONTRACT_I18N_KEYS, CONTRACT_WIZARD_I18N_KEYS,
  ContractPeople, ContractStandardFields, ContractWizardI18n, firstStep, generateInput, GenerateInput, hasChanged, hasUnsaved, invalidPeople, isOffered, keepAnswers, lastGenerated, needsContract,
  newVersionData, newVersionHints, offeredTemplates, openDetails, overlongAnswers, PeopleChoices, peopleChoicesOf, peopleFrom, presetSender, problemFieldLabels, requestDownload, SaveAttempt,
  StandardChoices, standardFrom, startAnswers, stepAfter, stepBefore, TemplateAnswers, TemplateEntry, TemplateList, TemplateRead, togglePerson, versionBlock, WizardAnswers, WizardData,
  WizardProblem, wizardProblem, WizardStep,
} from '@okr/business-contract-util';
import { TemplateService } from '@okr/content-pdf-template-data-access';
import { carryOverAnswers, checkAnswers } from '@okr/content-pdf-template-util';
import { FORM_I18N_KEYS, FormI18n } from '@okr/forms-util';
import { FirestoreService } from '@okr/shared-data-access';
import { AppStore, ModelSelectService } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { AvatarInfo, ContractCollection, ContractDocumentCollection, ContractModel, Field, FormDefinitionModel } from '@okr/shared-models';
import { fill, getAvatarInfo, getAvatarName, getTodayStr, hasRole, isModelSelect, ModelSelectChoice, projectModelChoices, sanitizeFileName } from '@okr/shared-util-core';

/** Why a contract gets no new version. */
type NewVersionBlock = 'notFound' | 'noFile' | 'signed' | 'signing' | 'template';

interface ContractWizardState {
  step: WizardStep;
  /** the first step was chosen; from then on only the user changes it */
  hasStarted: boolean;
  /** the contract that gets a new version; '' for a new contract */
  baseContractKey: string;
  /** a new version: `asking` waits for `startNewVersion`; the steps are there once it is `ready` */
  newVersionState: 'loading' | 'failed' | 'blocked' | 'asking' | 'ready';
  newVersionBlock: NewVersionBlock | undefined;
  /** what the new version started with */
  loaded: WizardData | undefined;
  isTemplateChanged: boolean;
  /** a party was replaced in the contract, so that somebody has to be chosen */
  haveChangedParties: boolean;
  chosen: TemplateEntry | undefined;
  peopleChoices: PeopleChoices;
  standardChoices: StandardChoices;
  answers: WizardAnswers;
  /** the answers for the templates chosen before; a template gets its own ones back */
  keptAnswers: TemplateAnswers[];
  /** the keys of the contract and the new file, set once when the wizard opens */
  contractKey: string;
  attempt: SaveAttempt;
  isSaving: boolean;
  isSaved: boolean;
  previewUrl: string;
  isPreviewLoading: boolean;
  missingAddress: string[];
  /** the file that is being made; one at a time */
  downloading: 'pdf' | 'docx' | '';
  /** the signers for whom the Word file has no marks */
  missingEmail: string[];
  problem: WizardProblem | undefined;
}

const initialState: ContractWizardState = {
  step: 'template',
  hasStarted: false,
  baseContractKey: '',
  newVersionState: 'loading',
  newVersionBlock: undefined,
  loaded: undefined,
  isTemplateChanged: false,
  haveChangedParties: false,
  chosen: undefined,
  peopleChoices: {},
  standardChoices: {},
  answers: startAnswers(),
  keptAnswers: [],
  contractKey: '',
  attempt: { docKey: '' },
  isSaving: false,
  isSaved: false,
  previewUrl: '',
  isPreviewLoading: false,
  missingAddress: [],
  downloading: '',
  missingEmail: [],
  problem: undefined,
};

/** cannot be the key of a template field: those start with a letter */
const HONEYPOT_KEY = '_wizard';

/** then step 1 says that the templates could not be loaded; a later answer still shows them */
const MAX_LOADING_MS = 10_000;

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * The contract wizard (spec 1.246). It holds only what the user chose; the people and the standard fields are computed
 * from that and the presets, so a preset cannot overwrite an entry. One instance per page.
 */
export const ContractWizardStore = signalStore(
  withState(initialState),
  withProps(() => ({
    appStore: inject(AppStore),
    firestoreService: inject(FirestoreService),
    documentService: inject(ContractDocumentService),
    generatorService: inject(ContractGeneratorService),
    modelSelectService: inject(ModelSelectService),
    templateService: inject(TemplateService),
    i18nService: inject(I18nService),
  })),
  withProps((store) => ({
    i18n: store.i18nService.translateAll({ ...CONTRACT_I18N_KEYS, ...CONTRACT_WIZARD_I18N_KEYS }) as ContractWizardI18n,
    formI18n: store.i18nService.translateAll(FORM_I18N_KEYS) as FormI18n,
    /** how often the user asked to read the templates again */
    templateRetries: signal(0),
  })),
  withProps((store) => ({
    /** the server may still answer; not when the device is offline, and not longer than `MAX_LOADING_MS` */
    isWaitingForTemplates: toSignal(merge(
      of(navigator.onLine !== false),
      fromEvent(window, 'online').pipe(map(() => true)),
      fromEvent(window, 'offline').pipe(map(() => false)),
      toObservable(store.templateRetries).pipe(filter((count) => count > 0), map(() => true)),
    ).pipe(switchMap((canAnswer) => (canAnswer ? concat(of(true), timer(MAX_LOADING_MS).pipe(map(() => false))) : of(false)))), { initialValue: true }),
    /** the templates, with the number of retries they answer; the former answer stays until there is a new one */
    templateAnswer: toSignal(toObservable(store.templateRetries).pipe(
      switchMap((retries) => (retries === 0 ? store.templateService.listWithMeta() : store.templateService.listAgainWithMeta()).pipe(
        switchMap(({ items, fromCache, failed }): Observable<TemplateRead> => {
          const candidates = items.filter((template) => template.category === 'contract' && !template.isArchived && template.currentVersion > 0);
          if (candidates.length === 0) return of({ loaded: [], fromCache, failed });
          return combineLatest(candidates.map((template) =>
            store.templateService.readVersion(template.okey, template.currentVersion).pipe(
              map((version) => ({ template, version, hasFailed: false })),
              catchError(() => of({ template, version: undefined, hasFailed: true })),
            ))).pipe(map((loaded) => ({ loaded, fromCache, failed })));
        }),
        catchError((error) => {
          console.error('ContractWizardStore: could not read the templates', error);
          return of<TemplateRead>({ loaded: [], fromCache: false, failed: true });
        }),
        map((read) => ({ read, retries })),
      )),
    )),
  })),

  withComputed((state) => ({
    isNewVersion: computed(() => state.baseContractKey() !== ''),
  })),

  withComputed((state) => ({
    templateList: computed<TemplateList>(() => {
      const answer = state.templateAnswer();
      return offeredTemplates(answer?.read, state.isWaitingForTemplates(), !!answer && answer.retries !== state.templateRetries());
    }),
    canManageTemplates: computed(() => hasRole('contentAdmin', state.appStore.currentUser())),
    people: computed(() => {
      // a new version does not propose a sender: the former one may have been replaced by hand
      const ownOrg = state.isNewVersion() ? undefined : state.appStore.getOrg(state.appStore.appConfig().ownerOrgId) ?? state.appStore.defaultOrg();
      const currentUser = getAvatarInfo(state.appStore.currentPerson(), 'person');
      const isOwner = !state.isNewVersion() && !!currentUser?.key && state.appStore.currentUser()?.okey === state.appStore.appConfig().ownerUserId;
      return peopleFrom(state.peopleChoices(), currentUser, presetSender(ownOrg && getAvatarInfo(ownOrg, 'org'), currentUser, isOwner));
    }),
    standard: computed(() => standardFrom(state.standardChoices(), state.chosen()?.template, state.peopleChoices().recipient)),
    fields: computed<Field[]>(() => state.chosen()?.version.fields ?? []),
  })),

  withComputed((state) => ({
    /** a new version keeps the template of its contract */
    templates: computed<TemplateEntry[]>(() => {
      if (!state.isNewVersion()) return state.templateList().entries;
      const chosen = state.chosen();
      return chosen ? [chosen] : [];
    }),
    data: computed<WizardData>(() => ({
      template: state.chosen()?.template,
      version: state.chosen()?.version,
      people: state.people(),
      standard: state.standard(),
      answers: state.answers().answers,
      baseDocKey: state.loaded()?.baseDocKey,
      base: state.loaded()?.base,
    })),
    /** the form of the template */
    definition: computed(() => {
      const definition = new FormDefinitionModel(state.appStore.tenantId());
      definition.fields = state.fields();
      definition.honeypotKey = HONEYPOT_KEY;
      return definition;
    }),
    /** the lists of the person, organisation and resource fields */
    choices: computed(() => {
      const choices: Record<string, ModelSelectChoice[]> = {};
      for (const field of state.fields().filter(isModelSelect)) {
        const docs = field.type === 'person' ? state.appStore.allPersons() : field.type === 'org' ? state.appStore.allOrgs() : state.appStore.allResources();
        choices[field.key] = projectModelChoices(field, docs as unknown as Record<string, unknown>[], state.appStore.tenantId());
      }
      return choices;
    }),
    otherI18n: computed(() => ({
      option: state.formI18n.field_other_option(),
      placeholder: state.formI18n.field_other_placeholder(),
      pleaseChoose: state.formI18n.renderer_please_choose(),
    })),
    pickI18n: computed(() => ({ none: state.formI18n.field_pick_none() })),
    /** the labels of the places and standard fields a refusal can name */
    problemLabels: computed<Record<string, string>>(() => ({
      recipient: state.i18n.wizard_recipient_label(),
      contact: state.i18n.wizard_contact_label(),
      sender: state.i18n.wizard_sender_label(),
      signersTheirs: state.i18n.wizard_signersTheirs_label(),
      signersOurs: state.i18n.wizard_signersOurs_label(),
      'contract.name': state.i18n.name_label(),
      'contract.contractType': state.i18n.contractType_label(),
      'contract.contractNumber': state.i18n.contractNumber_label(),
      'contract.startDate': state.i18n.startDate_label(),
      'contract.endDate': state.i18n.endDate_label(),
      'contract.confidentiality': state.i18n.confidentiality_label(),
    })),
  })),

  withComputed((state) => ({
    /** something the user entered would be lost */
    hasUnsaved: computed(() => {
      const loaded = state.loaded();
      if (state.isNewVersion()) return !!loaded && !state.isSaved() && hasChanged(loaded, state.data());
      return hasUnsaved({
        template: state.chosen()?.template,
        people: state.peopleChoices(),
        standard: state.standardChoices(),
        answers: [state.answers().answers, ...state.keptAnswers().map((kept) => kept.answers)],
      }, state.isSaved());
    }),
    canGoOn: computed(() => canLeaveStep(state.step(), state.data(), state.answers().isValid)),
    /** the user can only go on in the contract, or in the list when it is gone */
    needsContract: computed(() => needsContract(state.problem()?.kind, state.isNewVersion())),
    /** nothing else is going on, and everything is filled in: the file can be made */
    canMakeFile: computed(() => state.step() === 'preview' && !needsContract(state.problem()?.kind, state.isNewVersion())
      && !state.isSaving() && !state.isSaved() && !state.isPreviewLoading() && state.downloading() === ''
      && canLeaveStep('parties', state.data(), true) && canLeaveStep('details', state.data(), state.answers().isValid)),
    /** why there are no steps for a new version */
    newVersionText: computed(() => {
      if (state.newVersionState() === 'failed') return state.i18n.wizard_newVersion_failed();
      switch (state.newVersionBlock()) {
        case 'notFound': return state.i18n.wizard_newVersion_notFound();
        case 'noFile': return state.i18n.wizard_newVersion_noFile();
        case 'signed': return state.i18n.wizard_error_signed();
        case 'signing': return state.i18n.wizard_error_signing();
        case 'template': return state.i18n.version_templateGone();
        default: return '';
      }
    }),
    /** which template the later steps are about; it may have been chosen without asking */
    templateText: computed(() => {
      const template = state.chosen()?.template;
      return template && state.step() !== 'template' ? fill(state.i18n.wizard_template_chosen(), { name: template.name }) : '';
    }),
    problemText: computed(() => {
      const problem = state.problem();
      if (!problem) return '';
      // the texts for a new contract tell the user to choose another template
      if (state.isNewVersion() && problem.kind === 'template') return state.i18n.wizard_newVersion_templateOutdated();
      if (state.isNewVersion() && problem.kind === 'mismatch') return state.i18n.wizard_newVersion_mismatch();
      if (state.isNewVersion() && problem.kind === 'noAccount') return state.i18n.wizard_newVersion_noAccount();
      const fields = problemFieldLabels(problem.keys, state.fields(), state.problemLabels()).join(', ');
      if ((problem.kind === 'people' || problem.kind === 'answers') && fields === '') return state.i18n.wizard_error_check();
      return fill(state.i18n[`wizard_error_${problem.kind}`](), { fields, names: problem.names.join(', ') });
    }),
    /** why the current step cannot be left, where its form does not say so itself */
    hints: computed<string[]>(() => {
      if (state.step() === 'parties') {
        // whether a contact person is needed depends on the recipient
        const keys = invalidPeople(state.people() as ContractPeople).filter((key) => key !== 'contact' || !!state.people().recipient);
        const missing = problemFieldLabels(keys, [], state.problemLabels());
        return missing.length === 0 ? [] : [fill(state.i18n.wizard_missing(), { fields: missing.join(', ') })];
      }
      if (state.step() !== 'details') return [];
      // the forms mark a field only once it was touched
      const { answers, isValid } = state.answers();
      const names = (keys: string[]) => problemFieldLabels(keys, state.fields(), state.problemLabels()).join(', ');
      const pickers = state.fields().filter((field) => isModelSelect(field) && field.allowCustom !== true && state.choices()[field.key]?.length);
      const open = openDetails(state.data(), isValid, checkAnswers(state.fields(), answers, getTodayStr()).invalidKeys, pickers.map((field) => field.key));
      const hints = [
        ...(open.missing.length === 0 ? [] : [fill(state.i18n.wizard_missing(), { fields: names(open.missing) })]),
        ...(open.toCheck.length === 0 ? [] : [fill(state.i18n.wizard_error_answers(), { fields: names(open.toCheck) })]),
        ...overlongAnswers(state.fields(), answers).map(({ key, max }) => fill(state.i18n.wizard_tooLong(), { field: names([key]), max })),
      ];
      return hints.length === 0 && !isValid ? [state.i18n.wizard_error_check()] : hints;
    }),
    missingAddressText: computed(() =>
      state.missingAddress().length === 0 ? '' : fill(state.i18n.wizard_preview_missingAddress(), { names: state.missingAddress().join(', ') })),
    missingEmailText: computed(() =>
      state.missingEmail().length === 0 ? '' : fill(state.i18n.wizard_download_missingEmail(), { names: state.missingEmail().join(', ') })),
    accessText: computed(() => {
      const recipient = state.people().recipient;
      return recipient?.modelType === 'person' ? fill(state.i18n.wizard_preview_access(), { name: getAvatarName(recipient) }) : '';
    }),
  })),

  withMethods((store) => {
    let newestWizard = 0;
    let newestPreview = 0;
    let newestDownload = 0;

    const newKey = (collectionName: string) => doc(collection(store.firestoreService.firestore, collectionName)).id;

    /** Shows the problem in the step where the user can solve it. */
    const showProblem = (problem: WizardProblem) =>
      patchState(store, { problem, step: problem.step ?? store.step(), ...(problem.step ? { previewUrl: '' } : {}) });

    const loadPreview = async (): Promise<void> => {
      const input = generateInput(store.data());
      if (!input) return;
      const request = ++newestPreview;
      patchState(store, { isPreviewLoading: true, previewUrl: '', missingAddress: [], problem: undefined });
      try {
        const answer = await callWithRetry(() => store.generatorService.preview(input, 'pdf', store.data().baseDocKey), () => request === newestPreview, wait);
        if (answer) patchState(store, { isPreviewLoading: false, previewUrl: answer.url ?? '', missingAddress: answer.missingAddress });
      } catch (error) {
        // callWithRetry has dropped the error of an older request
        patchState(store, { isPreviewLoading: false });
        showProblem(wizardProblem(error, !store.isNewVersion()));
      }
    };

    /** An answer that is still on its way does not count any more, and the link is not kept: it expires. */
    const dropPreview = () => {
      newestPreview++;
      newestDownload++;
      patchState(store, { isPreviewLoading: false, previewUrl: '', missingAddress: [], downloading: '', missingEmail: [] });
    };

    /** What a new version of the contract starts with, or why there is none. Rejects when the server cannot be asked. */
    const readNewVersion = async (contractKey: string): Promise<{ block: NewVersionBlock } | { loaded: WizardData; hints: string[] }> => {
      const stored = await store.firestoreService.readObjectStrict<ContractModel>(`${ContractCollection}/${contractKey}`).catch((error) => {
        if (error?.code === 'permission-denied') return null;
        throw error;
      });
      if (!stored || stored.isArchived || !(stored.tenants ?? []).includes(store.appStore.tenantId())) return { block: 'notFound' };
      const contract: ContractModel = { ...stored, okey: contractKey };
      const chain = await store.documentService.readGeneratedChain(contract);
      const generated = lastGenerated(chain)?.generated;
      if (!generated) return { block: 'noFile' };
      const block = versionBlock(contract.documents?.find((ref) => ref.docKey === chain[0].okey), chain[0]);
      if (block) return { block };
      const entry = await store.templateService.readPublished(generated.templateKey);
      if (!entry || !isOffered(entry.template, entry.version)) return { block: 'template' };
      return { loaded: newVersionData(contract, chain, entry.template, entry.version, carryOverAnswers), hints: newVersionHints(contract, chain, entry.version.version) };
    };

    const goTo = (step: WizardStep) => {
      dropPreview();
      patchState(store, { step, problem: undefined });
      if (step === 'preview') void loadPreview();
    };

    const changePeople = (change: (choices: PeopleChoices) => PeopleChoices) =>
      patchState(store, { peopleChoices: change(store.peopleChoices()), problem: undefined });

    /** The signers shown on a side, changed by the user: from then on they are not preset any more. */
    const changeSigners = (side: 'ours' | 'theirs', person: AvatarInfo, isIncluded: boolean) => {
      const shown = (store.people().signers ?? []).filter((signer) => signer.side === side).map((signer) => signer.person);
      changePeople((choices) => ({ ...choices, [side]: togglePerson(shown, person, isIncluded) }));
    };

    return {
      loadPreview,

      /** The page is left: nothing is asked for it any more. */
      dropPreview,

      /** Reads the templates again after they could not be loaded. */
      reloadTemplates(): void {
        store.templateRetries.update((count) => count + 1);
      },

      /** Starts the wizard anew, for a new contract or for a new version of `baseContractKey`. */
      async open(baseContractKey = ''): Promise<void> {
        const opened = ++newestWizard;
        newestPreview++;
        newestDownload++;
        patchState(store, {
          ...initialState,
          baseContractKey,
          contractKey: baseContractKey || newKey(ContractCollection),
          attempt: { docKey: newKey(ContractDocumentCollection) },
        });
        if (!baseContractKey) return;
        try {
          const read = await readNewVersion(baseContractKey);
          if (opened !== newestWizard) return;
          if ('block' in read) {
            patchState(store, { newVersionState: 'blocked', newVersionBlock: read.block });
            return;
          }
          const { loaded, hints } = read;
          const haveChangedParties = hints.includes('partiesChanged');
          patchState(store, {
            loaded,
            hasStarted: true,
            haveChangedParties,
            step: firstStep(1, true, haveChangedParties),
            chosen: loaded.template && loaded.version && { template: loaded.template, version: loaded.version },
            peopleChoices: peopleChoicesOf(loaded.people),
            standardChoices: loaded.standard,
            answers: startAnswers(loaded.answers),
            isTemplateChanged: hints.includes('templateChanged'),
            newVersionState: hints.includes('uploadedNewer') ? 'asking' : 'ready',
          });
          // with the presets for what the contract does not say: the user did not enter those either
          patchState(store, { loaded: store.data() });
        } catch (error) {
          if (opened !== newestWizard) return;
          console.error('ContractWizardStore.open: could not read the contract', error);
          patchState(store, { newVersionState: 'failed' });
        }
      },

      /** The user knows that the changes of an uploaded file are not in the new version. */
      startNewVersion(): void {
        if (store.newVersionState() === 'asking') patchState(store, { newVersionState: 'ready' });
      },

      /** Makes a file and hands its link to `openFile`. Nothing is saved. */
      async download(format: 'pdf' | 'docx', openFile: (url: string, name: string) => Promise<void>): Promise<void> {
        const input = generateInput(store.data());
        if (!store.canMakeFile() || !input) return;
        const request = ++newestDownload;
        const isNewest = () => request === newestDownload;
        const { baseDocKey } = store.data();
        patchState(store, { downloading: format, problem: undefined, missingEmail: [] });
        try {
          // the server may still count the preview: then it is asked again, and the button just stays busy
          const preview = async (asked: GenerateInput, askedFormat: 'pdf' | 'docx') => {
            const answer = await callWithRetry(() => store.generatorService.preview(asked, askedFormat, baseDocKey), isNewest, wait);
            if (answer) patchState(store, { missingEmail: answer.missingEmail });
            return answer ?? {};
          };
          const url = await requestDownload(preview, input, format);
          if (!isNewest()) return;
          if (!url) throw new Error('ContractWizardStore.download: no link');
          await openFile(url, `${sanitizeFileName(input.standard.name)}.${format}`);
          if (isNewest()) patchState(store, { downloading: '' });
        } catch (error) {
          if (!isNewest()) return;
          // the code only: the message of the server may name what the user entered
          console.error('ContractWizardStore.download: could not make the file', (error as { code?: unknown })?.code ?? (error as Error)?.name);
          patchState(store, { downloading: '' });
          showProblem(wizardProblem(error, !store.isNewVersion()));
        }
      },

      next(): void {
        if (store.canGoOn()) goTo(stepAfter(store.step()));
      },

      back(): void {
        goTo(stepBefore(store.step()));
      },

      /** Keeps the loaded version to the end. The answers for the former template are put aside, in case it is chosen again. */
      chooseTemplate(entry: TemplateEntry): void {
        const chosen = store.chosen();
        if (chosen?.template.okey !== entry.template.okey || chosen.version.version !== entry.version.version) {
          const keptAnswers = chosen
            ? keepAnswers(store.keptAnswers(), chosen.template.okey, chosen.version.fields ?? [], store.answers())
            : store.keptAnswers();
          patchState(store, { chosen: entry, keptAnswers, answers: answersFor(keptAnswers, entry.template.okey, entry.version.fields ?? [], carryOverAnswers) });
        }
        patchState(store, { hasStarted: true });
        goTo('parties');
      },

      async selectPerson(target: 'recipientPerson' | 'senderPerson' | 'contact' | 'ours' | 'theirs'): Promise<void> {
        const person = await store.modelSelectService.selectPersonAvatar(undefined, undefined, false, false);
        if (!person?.key) return;
        if (target === 'recipientPerson') changePeople((choices) => changeRecipient(choices, person));
        else if (target === 'senderPerson') changePeople((choices) => ({ ...choices, sender: person }));
        else if (target === 'contact') changePeople((choices) => ({ ...choices, contact: person }));
        else changeSigners(target, person, true);
      },

      async selectOrg(target: 'recipientOrg' | 'senderOrg'): Promise<void> {
        const org = await store.modelSelectService.selectOrgAvatar();
        if (!org?.key) return;
        changePeople((choices) => (target === 'senderOrg' ? { ...choices, sender: org } : changeRecipient(choices, org)));
      },

      removeSigner(side: 'ours' | 'theirs', person: AvatarInfo): void {
        changeSigners(side, person, false);
      },

      setStandard(reported: ContractStandardFields): void {
        const standardChoices = changeStandard(store.standardChoices(), store.standard(), reported);
        // a refusal is about what was there before
        if (standardChoices !== store.standardChoices()) patchState(store, { standardChoices, problem: undefined });
      },

      setAnswers(reported: Record<string, unknown>): void {
        const answers = changeAnswers(store.fields(), store.answers(), reported);
        // the form also reports when it is built: that corrects nothing
        const isCorrected = !areSameAnswers(answers.answers, store.answers().answers);
        patchState(store, { answers, ...(isCorrected ? { problem: undefined } : {}) });
      },

      setAnswersValid(isValid: boolean): void {
        patchState(store, { answers: { ...store.answers(), isValid } });
      },

      /** Saves the contract, or its new version, as a draft. True when it is stored and the wizard is still the same one. */
      async save(): Promise<boolean> {
        const input = generateInput(store.data());
        if (!store.canMakeFile() || !input) return false;
        const contractKey = store.contractKey();
        const { baseDocKey, base } = store.data();
        const opened = newestWizard;
        const isSameWizard = () => opened === newestWizard;
        const attempt = attemptFor(store.attempt(), input, () => newKey(ContractDocumentCollection));
        patchState(store, { isSaving: true, problem: undefined, attempt });
        try {
          const answer = await callWithRetry(() => store.generatorService.save(input, contractKey, attempt.docKey, baseDocKey && base ? { baseDocKey, base } : undefined), isSameWizard, wait);
          if (!answer) return false;
          patchState(store, { isSaving: false, isSaved: true });
          return true;
        } catch (error) {
          const problem = wizardProblem(error, !store.isNewVersion());
          const isRefusedKey = problem.kind === 'alreadySaved' || problem.kind === 'changed';
          patchState(store, { isSaving: false, ...(isRefusedKey ? { attempt: { docKey: newKey(ContractDocumentCollection) } } : {}) });
          showProblem(problem);
          return false;
        }
      },

      /** What is left in the wizard is given up: the user goes on in the contract. */
      giveUp(): void {
        patchState(store, { isSaved: true, problem: undefined });
      },
    };
  }),

  withHooks((store) => ({
    onInit(): void {
      // the first step depends on the number of templates, so it waits for the list of the server
      effect(() => {
        const { entries: templates, isConfirmed } = store.templateList();
        if (!isConfirmed || store.hasStarted() || store.isNewVersion() || store.contractKey() === '' || templates.length === 0) return;
        untracked(() => {
          patchState(store, { hasStarted: true });
          if (firstStep(templates.length, false) === 'parties') store.chooseTemplate(templates[0]);
        });
      });
    },
    onDestroy(): void {
      store.dropPreview();
    },
  })),
);
