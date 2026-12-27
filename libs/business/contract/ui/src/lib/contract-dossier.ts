import { Component, computed, DestroyRef, effect, inject, input, output, signal, untracked } from '@angular/core';
import {
  IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle, IonChip, IonIcon, IonItem, IonLabel, IonList,
  IonListHeader, IonNote, IonSpinner, IonThumbnail, ModalController, ToastController,
} from '@ionic/angular';
import { Capacitor } from '@capacitor/core';

import { ContractDocumentRole, ContractDocState, ContractModel } from '@okr/shared-models';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { downloadToBrowser } from '@okr/shared-util-angular';
import { convertDateFormatToString, DateFormat, fill } from '@okr/shared-util-core';

import { ContractDocumentService, ContractGeneratorService, SignedContractDocument } from '@okr/business-contract-data-access';
import {
  ChainDoc, CONTRACT_I18N_KEYS, contractFileIconName, contractFileMimeType, ContractI18n, documentKeysSignature, EarlierVersion, earlierVersions,
  groupDocumentsByRole, isContractChanged, openSignature, pickFreshUrl, requestSignature,
  SendForSignatureResponse, sendRequestState, SignatureProblem, signatureOffer, SignatureStep, versionBlock,
} from '@okr/business-contract-util';

import { ContractDocumentUploadModal, ContractDocumentUploadResult } from './contract-document-upload.modal';

/** Signed URLs live ~10 minutes (spec 1.5 §7.2); a link older than this is re-signed on click. */
const SIGNED_URL_FRESH_MS = 8 * 60 * 1000;
/** How long the page waits for the file that the wizard has just saved. */
const SEND_REQUEST_WAIT_MS = 20_000;

/**
 * The contract's files (spec 1.5 §7), grouped by role. Links are signed once per change of the
 * dossier's key list — never on a timer; a click on a stale link re-signs first.
 */
@Component({
  selector: 'okr-contract-dossier',
  standalone: true,
  imports: [
    SvgIconPipe,
    IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonList, IonListHeader, IonItem, IonLabel, IonNote,
    IonThumbnail, IonIcon, IonChip, IonButton, IonSpinner,
  ],
  styles: [`
    @media (width <= 600px) { ion-card { margin: 5px;} }
    ion-card-title { font-size: 1rem; }
    .title-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    ion-thumbnail img { object-fit: cover; }
    ion-thumbnail ion-icon { width: 100%; height: 100%; }
  `],
  template: `
    <ion-card>
      <ion-card-header>
        <div class="title-row">
          <ion-card-title>{{ i18n.dossier() }}</ion-card-title>
          @if (canEdit()) {
            <ion-button fill="clear" size="small" [disabled]="uploading()" (click)="addFile()">
              @if (uploading()) {
                <ion-spinner slot="start" name="crescent" />
              } @else {
                <ion-icon slot="start" src="{{ 'add-circle' | svgIcon }}" />
              }
              {{ i18n.upload() }}
            </ion-button>
          }
        </div>
      </ion-card-header>
      <ion-card-content class="ion-no-padding">
        @if (uploading()) {
          <ion-item lines="none"><ion-note>{{ i18n.file_uploading() }}</ion-note></ion-item>
        }
        @if (uploadProblem(); as problem) {
          <ion-item lines="none"><ion-note color="danger">{{ problem === 'priorReplaced' ? i18n.file_priorReplaced() : i18n.file_uploadError() }}</ion-note></ion-item>
        }
        @if (shareFailed()) {
          <ion-item lines="none"><ion-note color="danger">{{ i18n.file_shared_error() }}</ion-note></ion-item>
        }
        @if (signFailed()) {
          <ion-item lines="none"><ion-note color="warning">{{ i18n.file_signError() }}</ion-note></ion-item>
        }
        @if (groups().length === 0) {
          <ion-item lines="none"><ion-note>{{ i18n.file_empty() }}</ion-note></ion-item>
        } @else {
          <ion-list lines="inset">
            @for (group of groups(); track group.role) {
              <ion-list-header><ion-label>{{ roleLabel(group.role) }}</ion-label></ion-list-header>
              @for (doc of group.documents; track doc.docKey) {
                @let signed = signedByKey().get(doc.docKey);
                <ion-item [href]="signed?.url" target="_blank" rel="noopener" [detail]="false"
                  [attr.aria-label]="i18n.file_open() + ': ' + (doc.title || signed?.name || '')"
                  (click)="onOpen($event, doc.docKey)">
                  <ion-thumbnail slot="start">
                    @if (signed?.thumbnailUrl) {
                      <img [src]="signed?.thumbnailUrl" [alt]="doc.title" loading="lazy" />
                    } @else {
                      <ion-icon src="{{ fileIcon(signed) | svgIcon:'filetypes' }}" />
                    }
                  </ion-thumbnail>
                  <ion-label class="ion-text-wrap">{{ doc.title || signed?.name || doc.docKey }}</ion-label>
                  @if (doc.sharedWithMembers) {
                    <ion-chip slot="end" color="primary">{{ i18n.file_shared_chip() }}</ion-chip>
                  }
                  <ion-chip slot="end" [outline]="true">{{ docStateLabel(doc.docState) }}</ion-chip>
                  @if (canEdit()) {
                    @let shareLabel = doc.sharedWithMembers ? i18n.file_shared_unshare() : i18n.file_shared_share();
                    <ion-button slot="end" fill="clear" size="small"
                      [disabled]="sharing() === doc.docKey || (!doc.sharedWithMembers && isStrict())"
                      [title]="isStrict() && !doc.sharedWithMembers ? i18n.file_shared_blocked() : shareLabel"
                      [attr.aria-label]="shareLabel" [attr.aria-pressed]="!!doc.sharedWithMembers"
                      (click)="toggleShared($event, doc.docKey, !doc.sharedWithMembers)">
                      <ion-icon slot="icon-only" src="{{ (doc.sharedWithMembers ? 'people' : 'lock-closed') | svgIcon }}" />
                    </ion-button>
                  }
                </ion-item>
              }
            }
          </ion-list>
        }
        @if (hasChainFailed()) {
          <ion-item lines="none">
            <ion-note color="warning" role="alert">{{ i18n.version_failed() }}</ion-note>
            <ion-button slot="end" fill="clear" size="small" (click)="retryChain.emit()">{{ i18n.version_retry() }}</ion-button>
          </ion-item>
        }
        @if (canCreateVersion()) {
          @if (isTemplateGone()) {
            <ion-item lines="none"><ion-note>{{ i18n.version_templateGone() }}</ion-note></ion-item>
          } @else {
            <ion-button class="ion-margin-start" fill="clear" size="small" (click)="newVersion.emit()">
              <ion-icon slot="start" src="{{ 'document' | svgIcon }}" />
              {{ i18n.version_new() }}
            </ion-button>
          }
        }
        @if (sentText(); as text) {
          <ion-item lines="none"><ion-note>{{ text }}</ion-note></ion-item>
        }
        @if (sendingText(); as text) {
          <ion-item lines="none"><ion-spinner slot="start" name="crescent" /><ion-note role="status">{{ text }}</ion-note></ion-item>
        } @else if (canEdit()) {
          @switch (offer()) {
            @case ('send') {
              <ion-button class="ion-margin-start" fill="clear" size="small" (click)="send()">
                <ion-icon slot="start" src="{{ 'send' | svgIcon }}" />
                {{ i18n.sign_send() }}
              </ion-button>
            }
            @case ('notPdf') {
              <ion-item lines="none"><ion-note>{{ i18n.sign_error_notPdf() }}</ion-note></ion-item>
            }
          }
        }
        @if (sendProblemText(); as text) {
          <ion-item lines="none"><ion-note color="danger" role="alert">{{ text }}</ion-note></ion-item>
        }
        @if (earlier().length > 0) {
          <ion-list lines="inset">
            <ion-list-header><ion-label>{{ i18n.priorVersions() }}</ion-label></ion-list-header>
            @for (version of earlier(); track version.docKey) {
              <ion-item button [detail]="false" [disabled]="opening() !== ''" (click)="openEarlier(version)">
                <ion-thumbnail slot="start"><ion-icon src="{{ versionIcon(version) | svgIcon:'filetypes' }}" /></ion-thumbnail>
                <ion-label class="ion-text-wrap">
                  {{ versionLabel(version) }}
                  @if (versionDate(version); as date) { <p>{{ date }}</p> }
                </ion-label>
                @if (opening() === version.docKey) { <ion-spinner slot="end" name="crescent" /> }
                <ion-chip slot="end" [outline]="true">{{ versionState(version) }}</ion-chip>
              </ion-item>
            }
          </ion-list>
          @if (openFailed()) {
            <ion-item lines="none"><ion-note color="warning" role="alert">{{ i18n.file_signError() }}</ion-note></ion-item>
          }
        }
      </ion-card-content>
    </ion-card>
  `,
})
export class ContractDossier {
  private readonly documentService = inject(ContractDocumentService);
  private readonly generatorService = inject(ContractGeneratorService);
  private readonly modalController = inject(ModalController);
  private readonly toastController = inject(ToastController);
  protected readonly i18n = inject(I18nService).translateAll(CONTRACT_I18N_KEYS) as ContractI18n;

  public readonly contract = input.required<ContractModel>();
  public readonly canEdit = input(false);
  /** the generated file with its earlier versions, newest first (spec 1.246) */
  public readonly chain = input<ChainDoc[]>([]);
  public readonly isTemplateGone = input(false);
  /** the earlier versions could not be read; false for somebody who only may not see them */
  public readonly hasChainFailed = input(false);
  public readonly retryChain = output<void>();
  /** the user wants a new version of the generated file */
  public readonly newVersion = output<void>();
  /** the file that the wizard has just saved to be sent for signature, '' = none; it starts once the file is in the chain */
  public readonly sendRequested = input('');
  /** the request of the wizard is taken up */
  public readonly sendTaken = output<void>();
  /** the contract was sent, or may have been: the contract and its files are to be read again */
  public readonly sendDone = output<void>();
  /** emitted after a successful upload or share change, so the store reloads the contract */
  public readonly changed = output<void>();

  protected readonly groups = computed(() => groupDocumentsByRole(this.contract().documents));
  protected readonly earlier = computed(() => earlierVersions(this.chain()));
  protected readonly canCreateVersion = computed(() => {
    const head = this.chain().at(0);
    return this.canEdit() && !!head && !versionBlock(this.contract().documents?.find((ref) => ref.docKey === head.okey), head);
  });
  /** docKey of the earlier version that is being opened, '' = none */
  protected readonly opening = signal('');
  protected readonly openFailed = signal(false);
  /** whether the newest file can be sent for signature */
  protected readonly offer = computed(() => signatureOffer(this.contract(), this.chain()));
  /** not next to «is being sent», and not while it is unknown whether the contract was sent */
  protected readonly sentText = computed(() => {
    const signing = openSignature(this.chain());
    const isOpen = this.sendingText() !== '' || this.sendProblem()?.kind === 'unclear';
    return signing && !isOpen ? fill(this.i18n.sign_sent(), { date: convertDateFormatToString(signing.startedAt, DateFormat.StoreDateTime, DateFormat.ViewDate, false) }) : '';
  });
  private readonly sending = signal<'' | SignatureStep>('');
  protected readonly sendingText = computed(() => {
    if (this.sending() === 'starting') return this.i18n.sign_sending();
    const isWaiting = this.sendRequested() !== '' && !this.hasChainFailed();
    return this.sending() !== '' || isWaiting ? this.i18n.sign_preparing() : '';
  });
  private readonly sendProblem = signal<SignatureProblem | undefined>(undefined);
  protected readonly sendProblemText = computed(() => {
    const problem = this.sendProblem();
    return problem ? fill(this.i18n[`sign_error_${problem.kind}`](), { names: problem.names.join(', ') }) : '';
  });
  private isDestroyed = false;
  /** a string, so the effect below re-runs only when the key list really changes */
  private readonly keySignature = computed(() => documentKeysSignature(this.contract().documents));

  protected readonly signedByKey = signal(new Map<string, SignedContractDocument>());
  protected readonly signFailed = signal(false);
  protected readonly uploading = signal(false);
  protected readonly uploadProblem = signal<'failed' | 'priorReplaced' | undefined>(undefined);
  /** docKey whose member share is being changed, '' = none */
  protected readonly sharing = signal('');
  protected readonly shareFailed = signal(false);
  /** a missing flag counts as strict, like on the server (spec 1.97 §5.2) */
  protected readonly isStrict = computed(() => this.contract().isStrictlyConfidential !== false);
  private signedAt = 0;
  private signRequest = 0;

  constructor() {
    effect(() => {
      const signature = this.keySignature();
      untracked(() => void this.sign(signature));
    });
    effect((onCleanup) => {
      const docKey = this.sendRequested();
      if (docKey === '' || this.hasChainFailed()) return;
      const chain = this.chain();
      const state = this.canEdit() ? sendRequestState(docKey, chain) : 'waiting';
      if (state === 'waiting') {
        // the file may be on its way, or never come: the page does not wait for ever
        const timer = setTimeout(() => this.dropSendRequest(chain.length > 0 ? 'changed' : 'connection'), SEND_REQUEST_WAIT_MS);
        onCleanup(() => clearTimeout(timer));
        return;
      }
      untracked(() => {
        if (state === 'replaced') return this.dropSendRequest('changed');
        this.sendTaken.emit();
        void this.send();
      });
    });
    inject(DestroyRef).onDestroy(() => { this.isDestroyed = true; });
  }

  protected roleLabel(role: ContractDocumentRole): string {
    return this.i18n[`role_${role}`]?.() ?? role;
  }

  protected docStateLabel(state: ContractDocState): string {
    return this.i18n[`docState_${state}`]?.() ?? state;
  }

  protected fileIcon(signed: SignedContractDocument | undefined): string {
    return contractFileIconName(signed?.mimeType);
  }

  /**
   * Signs the dossier's files; a late answer to an outdated key list is dropped. Never throws.
   * @returns true only when this call applied fresh results (a failure keeps the old, possibly expired map)
   */
  private async sign(signature: string): Promise<boolean> {
    const request = ++this.signRequest;
    const keys = signature ? signature.split('|') : [];
    if (keys.length === 0) {
      this.signedByKey.set(new Map());
      this.signFailed.set(false);
      return true;
    }
    try {
      const documents = await this.documentService.sign(keys);
      if (request !== this.signRequest) return false;
      this.signedByKey.set(new Map(documents.map((d) => [d.key, d])));
      this.signedAt = Date.now();
      this.signFailed.set(false);
      return true;
    } catch (error) {
      if (request !== this.signRequest) return false;
      console.error('ContractDossier.sign: could not sign the dossier files', error);
      this.signFailed.set(true);
      return false;
    }
  }

  /**
   * A fresh link opens through the item's own anchor. A stale one is re-signed first; the tab is
   * opened synchronously (still inside the tap, so no popup blocker) and pointed at the new URL.
   */
  protected async onOpen(event: Event, docKey: string): Promise<void> {
    const fresh = Date.now() - this.signedAt < SIGNED_URL_FRESH_MS;
    if (fresh) return; // signed: the anchor opens it; not signed (unreadable): the item has no href
    event.preventDefault();
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    const signedOk = await this.sign(this.keySignature());
    // never fall back to the expired URL: on a failed re-sign the note above explains it
    const url = pickFreshUrl(signedOk, this.signedByKey().get(docKey));
    if (tab && url) tab.location.href = url;
    else tab?.close();
  }

  protected versionIcon(version: EarlierVersion): string {
    return contractFileIconName(version.mimeType);
  }

  protected versionLabel(version: EarlierVersion): string {
    return fill(this.i18n.version_number(), { version: version.version });
  }

  protected versionDate(version: EarlierVersion): string {
    return version.date ? convertDateFormatToString(version.date, DateFormat.StoreDate, DateFormat.ViewDate, false) : '';
  }

  protected versionState(version: EarlierVersion): string {
    return version.state === 'uploaded' ? this.i18n.version_uploaded() : this.docStateLabel(version.state);
  }

  /** Opens an earlier version with a link of its own; in the browser the tab is opened inside the tap, as in `onOpen`. */
  protected async openEarlier(version: EarlierVersion): Promise<void> {
    if (this.opening() !== '') return;
    const tab = Capacitor.isNativePlatform() ? null : window.open('', '_blank');
    if (tab) tab.opener = null;
    this.opening.set(version.docKey);
    this.openFailed.set(false);
    try {
      const url = (await this.documentService.sign([version.docKey])).find((signed) => signed.key === version.docKey)?.url;
      if (!url) throw new Error('no link for this file');
      if (tab) tab.location.href = url;
      else await downloadToBrowser(this.toastController, url);
    } catch (error) {
      tab?.close();
      console.error('ContractDossier.openEarlier: could not open the file', error);
      this.openFailed.set(true);
    } finally {
      this.opening.set('');
    }
  }

  /** spec 1.97 §5.2: the button sits inside the file's link item, so the tap must not open the file. */
  protected async toggleShared(event: Event, docKey: string, shared: boolean): Promise<void> {
    event.preventDefault();
    event.stopPropagation();
    this.sharing.set(docKey);
    this.shareFailed.set(false);
    try {
      await this.documentService.setShared(this.contract().okey, docKey, shared);
      this.changed.emit();
    } catch (error) {
      console.error('ContractDossier.toggleShared: could not change the member share', error);
      this.shareFailed.set(true);
    } finally {
      this.sharing.set('');
    }
  }

  /** The file of the wizard is not the newest one (any more): the user is told, and decides again. */
  private dropSendRequest(kind: SignatureProblem['kind']): void {
    this.sendTaken.emit();
    this.sendProblem.set({ kind, names: [] });
  }

  /** Shows who would sign what, and sends exactly that once the user has confirmed it. */
  protected async send(): Promise<void> {
    const baseDocKey = this.chain().at(0)?.okey;
    if (!baseDocKey || this.sending() !== '' || this.offer() !== 'send') return;
    const contractKey = this.contract().okey;
    const isHere = () => !this.isDestroyed && this.contract().okey === contractKey;
    // a new key for every attempt of the user; it stands for one run
    const request = { contractKey, baseDocKey, docKey: crypto.randomUUID() };
    this.sendProblem.set(undefined);
    const { problem, mustReload } = await requestSignature({
      prepare: () => this.generatorService.prepareSignature(request),
      confirm: (prepared) => this.confirmSignature(prepared),
      start: (fingerprint) => this.generatorService.startSignature({ ...request, fingerprint }),
      onStep: (step) => this.sending.set(step),
      isHere,
      wait: (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }),
    });
    this.sending.set('');
    if (problem) {
      // the kind only: the details of the server name people
      console.error('ContractDossier.send: could not send the contract for signature', problem.kind);
      this.sendProblem.set(problem);
    }
    if (mustReload) this.sendDone.emit();
  }

  private async confirmSignature({ signers, url }: SendForSignatureResponse): Promise<boolean> {
    const { ContractSignConfirmModal } = await import('./contract-sign-confirm.modal');
    const modal = await this.modalController.create({ component: ContractSignConfirmModal, componentProps: { signers, url } });
    await modal.present();
    return (await modal.onWillDismiss()).role === 'confirm';
  }

  protected async addFile(): Promise<void> {
    const modal = await this.modalController.create({
      component: ContractDocumentUploadModal,
      componentProps: { documents: this.contract().documents ?? [] },
    });
    await modal.present();
    const { data, role } = await modal.onWillDismiss<ContractDocumentUploadResult>();
    if (role !== 'confirm' || !data) return;

    this.uploading.set(true);
    this.uploadProblem.set(undefined);
    try {
      // the server checks the declared type: name it even when the browser could not (HEIC on Chrome)
      const type = contractFileMimeType(data.file.name, data.file.type);
      const file = type === data.file.type ? data.file : new File([data.file], data.file.name, { type });
      await this.documentService.upload(this.contract().okey, file, {
        role: data.role, title: data.title, docState: data.docState,
        ...(data.priorVersionKey ? { priorVersionKey: data.priorVersionKey } : {}),
      });
      this.changed.emit();
    } catch (error) {
      console.error('ContractDossier.addFile: upload failed', error);
      const isPriorReplaced = isContractChanged(error);
      this.uploadProblem.set(isPriorReplaced ? 'priorReplaced' : 'failed');
      // so that the newest file is there to be chosen
      if (isPriorReplaced) this.changed.emit();
    } finally {
      this.uploading.set(false);
    }
  }
}
