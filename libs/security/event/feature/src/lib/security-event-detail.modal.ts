import { ChangeDetectionStrategy, Component, computed, inject, input, resource, signal } from '@angular/core';
import { rxResource } from '@angular/core/rxjs-interop';
import {
  ActionSheetController, ActionSheetOptions, AlertController, IonButton, IonCard, IonCardContent, IonCardHeader, IonCardTitle,
  IonChip, IonCol, IonContent, IonGrid, IonIcon, IonItem, IonLabel, IonList, IonNote, IonRow, IonSpinner, ModalController, ToastController,
} from '@ionic/angular';
import { of } from 'rxjs';

import { StepUpRunner } from '@okr/auth-feature';
import { SecurityEventService } from '@okr/security-event-data-access';
import {
  activityWindow, availableSecurityActions, collapseDeployActivities, formatIsoDateTime, formatStoreDateTime, needsSecurityConfirm,
  SECURITY_ACTIVITY_PAGE_SIZE, SECURITY_EVENT_I18N_KEYS, SECURITY_EVENT_PAGE_I18N_KEYS, securityActionErrorKey, SecurityEventI18n, SecurityEventPageI18n,
  securityActorLabel, SecurityOperatorAction, securityEventSubject, securityReportView, securityRuleLabel, securityWhenWho, severityColor,
  sortActivitiesNewestFirst, sortHistoryNewestFirst,
} from '@okr/security-event-util';
import { AppStore } from '@okr/shared-feature';
import { I18nService } from '@okr/shared-i18n';
import { SvgIconPipe } from '@okr/shared-pipes';
import { ButtonCopy, Header, Spinner } from '@okr/shared-ui';
import {
  confirm, createActionSheetButton, createActionSheetDivider, createActionSheetOptions, resourceParams, showToast,
} from '@okr/shared-util-angular';
import { fill, getCountryName, getFullName } from '@okr/shared-util-core';

import { SecurityReportStore } from './security-report.store';

const ACTION_ICONS: Record<SecurityOperatorAction, string> = {
  acknowledge: 'checkmark',
  falsePositive: 'thumbs-up',
  note: 'note',
  forceLogout: 'logout',
  disableAccount: 'lock-closed',
  allowOnce: 'globe',
  legalHold: 'shield',
  releaseHold: 'lock-open',
};

/**
 * The detail of a security event (spec 1.228 §6.2): every field, the fired rules with their labels, the case
 * history (newest first, with the result of the hash-chain check `verify`), the activity timeline of the user
 * (or, for an anonymous event, of the IP) ±7 days, and the operator actions in an ActionSheet. The actions run
 * through `handleSecurityEvent`; the event, its history and the check update live afterwards.
 *
 * Injects no store: the list store opens it with `eventKey`, and it reads what it shows itself.
 */
@Component({
  selector: 'okr-security-event-detail-modal',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Header, Spinner, ButtonCopy, SvgIconPipe,
    IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonGrid, IonRow, IonCol, IonLabel, IonNote,
    IonChip, IonList, IonItem, IonButton, IonIcon, IonSpinner,
  ],
  styles: [`
    .field-label { opacity: 0.7; }
    ion-col { word-break: break-word; }
    .verified { color: var(--ion-color-success); font-weight: 600; }
    .broken { color: var(--ion-color-danger); font-weight: 600; }
    .checksum { font-family: monospace; word-break: break-all; user-select: text; }
    .small { font-size: 0.85em; }
  `],
  template: `
    <okr-header [i18n]="{ title: i18n.detail_title() }" [isModal]="true" />
    <ion-content class="ion-no-padding">
      @if (eventResource.isLoading() && !eventResource.hasValue()) {
        <okr-spinner />
      } @else if (event(); as e) {
        <ion-card>
          <ion-card-header>
            <ion-card-title>
              <ion-chip [color]="color()">{{ label(labels.severity, e.severity) }}</ion-chip>
              {{ label(labels.type, e.type) }}
            </ion-card-title>
          </ion-card-header>
          <ion-card-content>
            <ion-grid>
              @for (f of fields(); track f.label) {
                <ion-row>
                  <ion-col size="12" size-md="4" class="field-label">{{ f.label }}</ion-col>
                  <ion-col size="12" size-md="8">{{ f.value }}</ion-col>
                </ion-row>
              }
            </ion-grid>
            <ion-button (click)="showActions()">
              <ion-icon slot="start" src="{{ 'ellipsis-vertical' | svgIcon }}" />
              {{ i18n.detail_actions() }}
            </ion-button>
            <ion-button fill="outline" [disabled]="report().isBlocked" (click)="downloadReport()">
              @if (report().isRunning) {
                <ion-spinner slot="start" name="crescent" />
              } @else {
                <ion-icon slot="start" src="{{ 'download' | svgIcon }}" />
              }
              {{ i18n.report_download() }}
            </ion-button>
            <div role="status">
              @if (report().runningText; as text) { <p>{{ text }}</p> }
              @if (report().result; as result) { <p>{{ i18n[result.textKey]() }}</p> }
            </div>
            @if (report().result?.sha256; as sum) {
              <p class="small">{{ i18n.report_file() }}: {{ report().result?.fileName }}</p>
              <p class="small">{{ i18n.report_checksum() }}</p>
              <p class="checksum">{{ sum }}</p>
              <okr-button-copy [i18n]="{}" [value]="sum" [label]="i18n.report_copy()" />
            }
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n.rules_title() }}</ion-card-title></ion-card-header>
          <ion-card-content>
            @if (e.rules.length === 0) {
              <ion-note>{{ i18n.rules_empty() }}</ion-note>
            } @else {
              <ion-list lines="none">
                @for (r of e.rules; track r) {
                  <ion-item><ion-label class="ion-text-wrap">{{ ruleLabel(r) }}</ion-label></ion-item>
                }
              </ion-list>
            }
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n.history_title() }}</ion-card-title></ion-card-header>
          <ion-card-content>
            @if (verifyText(); as v) { <p [class]="v.cls">{{ v.text }}</p> }
            @if (history().length === 0) {
              <ion-note>{{ i18n.history_empty() }}</ion-note>
            } @else {
              <ion-list lines="inset">
                @for (h of history(); track h.okey) {
                  <ion-item>
                    <ion-label class="ion-text-wrap">
                      <h3>{{ h.text || h.kind }}</h3>
                      <p class="small">{{ whenWho(formatIso(h.at), actorLabel(h.by)) }}</p>
                    </ion-label>
                  </ion-item>
                }
              </ion-list>
            }
          </ion-card-content>
        </ion-card>

        <ion-card>
          <ion-card-header><ion-card-title>{{ i18n.activity_title() }}</ion-card-title></ion-card-header>
          <ion-card-content>
            @if (activities().length === 0) {
              <ion-note>{{ i18n.activity_empty() }}</ion-note>
            } @else {
              <ion-list lines="inset">
                @if (deploysText(); as text) {
                  <ion-item>
                    <ion-label class="ion-text-wrap">{{ text }}</ion-label>
                    <ion-button slot="end" fill="clear" (click)="showDeploys.set(!showDeploys())">
                      {{ showDeploys() ? i18n.activity_deploys_hide() : i18n.activity_deploys_show() }}
                    </ion-button>
                  </ion-item>
                }
                @for (a of visibleActivities(); track a.okey) {
                  <ion-item>
                    <ion-label class="ion-text-wrap">
                      <h3>{{ a.type }} @if (a.country) { · {{ a.country }} } @if (a.asnOrg) { · {{ a.asnOrg }} }</h3>
                      <p class="small">{{ formatIso(a.at) }} @if (a.ip) { · {{ a.ip }} } @if (a.functionName) { · {{ a.functionName }} }</p>
                    </ion-label>
                  </ion-item>
                }
              </ion-list>
              @if (moreText(); as text) {
                <ion-button fill="clear" expand="block" (click)="showMore()">{{ text }}</ion-button>
              }
            }
          </ion-card-content>
        </ion-card>
      } @else {
        <p class="ion-padding"><ion-note>{{ i18n.result_not_found() }}</ion-note></p>
      }
    </ion-content>
  `,
})
export class SecurityEventDetailModal {
  private readonly service = inject(SecurityEventService);
  private readonly appStore = inject(AppStore);
  private readonly reportStore = inject(SecurityReportStore);
  private readonly stepUp = inject(StepUpRunner);
  private readonly i18nService = inject(I18nService);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertController = inject(AlertController);
  private readonly toastController = inject(ToastController);
  private readonly modalController = inject(ModalController);
  private readonly imgixBaseUrl = this.appStore.env.services.imgixBaseUrl;

  protected readonly i18n = this.i18nService.translateAll(SECURITY_EVENT_PAGE_I18N_KEYS) as SecurityEventPageI18n;
  protected readonly labels = {
    type: this.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.type),
    severity: this.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.severity),
    status: this.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.status),
    action: this.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.action),
    rule: this.i18nService.translateAll(SECURITY_EVENT_I18N_KEYS.rule),
  } as SecurityEventI18n;

  public readonly eventKey = input.required<string>();

  protected readonly eventResource = rxResource({
    params: () => this.eventKey(),
    stream: ({ params }) => this.service.read(params),
  });
  protected readonly event = computed(() => this.eventResource.value());
  protected readonly color = computed(() => severityColor(this.event()?.severity ?? 'info'));

  private readonly historyResource = rxResource({
    params: () => this.eventKey(),
    stream: ({ params }) => this.service.history(params),
  });
  protected readonly history = computed(() => sortHistoryNewestFirst(this.historyResource.value() ?? []));

  /** the user's activities ±7 days; an anonymous event shows its IP's instead */
  private readonly activityResource = rxResource({
    params: resourceParams(() => {
      const e = this.event();
      const window = e ? activityWindow(e.createdAt) : undefined;
      if (!e || !window) return undefined;
      if (e.uid) return { field: 'uid' as const, value: e.uid, ...window };
      if (e.ip) return { field: 'ip' as const, value: e.ip, ...window };
      return undefined;
    }),
    stream: ({ params }) => {
      if (!params) return of([]);
      return params.field === 'uid'
        ? this.service.activities(params.value, params.from, params.to)
        : this.service.activitiesByIp(params.value, params.from, params.to);
    },
  });
  protected readonly activities = computed(() => sortActivitiesNewestFirst(this.activityResource.value() ?? []));
  private readonly collapsed = computed(() => collapseDeployActivities(this.activities()));
  /** lists the deploy rows one by one instead of the summary only */
  protected readonly showDeploys = signal(false);
  private readonly activityLimit = signal(SECURITY_ACTIVITY_PAGE_SIZE);
  private readonly listedActivities = computed(() => this.showDeploys() ? this.activities() : this.collapsed().rows);
  protected readonly visibleActivities = computed(() => this.listedActivities().slice(0, this.activityLimit()));
  protected readonly deploysText = computed(() => {
    const d = this.collapsed().deploys;
    return d ? fill(this.i18n.activity_deploys(), { count: d.count, from: formatIsoDateTime(d.from), to: formatIsoDateTime(d.to) }) : '';
  });
  protected readonly moreText = computed(() => {
    const count = this.listedActivities().length - this.visibleActivities().length;
    return count > 0 ? fill(this.i18n.activity_more(), { count }) : '';
  });

  /** the hash-chain check; runs again whenever the history grows */
  private readonly verifyResource = resource({
    params: resourceParams(() => ({ eventKey: this.eventKey(), entries: this.historyResource.value()?.length ?? 0 })),
    loader: ({ params }) => this.service.handle({ eventKey: params.eventKey, action: 'verify' }),
  });
  protected readonly verifyText = computed(() => {
    if (this.verifyResource.error()) return { cls: 'broken', text: this.i18n.history_unverified() };
    const result = this.verifyResource.value();
    if (!result) return undefined;
    if (result.ok) return { cls: 'verified', text: this.i18n.history_verified() };
    return { cls: 'broken', text: fill(this.i18n.history_broken(), { index: result.brokenAt ?? '?' }) };
  });

  protected readonly personName = computed(() => {
    const e = this.event();
    const person = e?.personKey ? this.appStore.getPerson(e.personKey) : undefined;
    return person ? getFullName(person.firstName, person.lastName) : '';
  });

  protected readonly fields = computed(() => {
    const e = this.event();
    if (!e) return [];
    const i = this.i18n;
    const rows: { label: string; value: string }[] = [
      { label: i.field_created(), value: formatStoreDateTime(e.createdAt) },
      { label: i.field_status(), value: this.label(this.labels.status, e.status) },
      { label: i.field_severity(), value: `${this.label(this.labels.severity, e.severity)} (${i.field_score()} ${e.score})` },
      { label: i.field_type(), value: this.label(this.labels.type, e.type) },
      { label: i.field_person(), value: [this.personName(), e.personKey, e.uid].filter(Boolean).join(' · ') },
      { label: i.field_login(), value: e.loginName },
      { label: i.field_ip(), value: e.ip },
      { label: i.field_country(), value: e.country },
      { label: i.field_network(), value: [e.asn ? `AS${e.asn}` : '', e.asnOrg].filter(Boolean).join(' ') },
      { label: i.field_user_agent(), value: e.userAgent },
      { label: i.field_count(), value: String(e.count) },
      { label: i.field_handled(), value: securityWhenWho(this.actorLabel(e.handledBy), e.handledAt ? formatIsoDateTime(e.handledAt) : '') },
      { label: i.field_note(), value: e.note },
      { label: i.field_legal_hold(), value: e.legalHold ? i.yes() : i.no() },
      { label: i.field_details(), value: Object.entries(e.details ?? {}).map(([k, v]) => `${k}: ${v}`).join(', ') },
    ];
    return rows.filter((r) => r.value !== '' && r.value !== undefined);
  });

  protected readonly formatIso = formatIsoDateTime;
  protected readonly whenWho = securityWhenWho;

  /** the report of this event, also one made before the detail was opened again */
  protected readonly report = computed(() =>
    securityReportView({ running: this.reportStore.running(), results: this.reportStore.results() }, this.eventKey(), this.i18n));

  protected showMore(): void {
    this.activityLimit.update((limit) => limit + SECURITY_ACTIVITY_PAGE_SIZE);
  }

  /** Makes the forensic report of this event and downloads it (spec 1.228 §6.3). */
  protected async downloadReport(): Promise<void> {
    const e = this.event();
    if (!e) return;
    await this.reportStore.download(this.eventKey(), `${this.label(this.labels.type, e.type)}, ${formatStoreDateTime(e.createdAt)}`);
  }

  /** Who wrote a history entry, as a name or a neutral text. */
  protected actorLabel(by: string): string {
    return securityActorLabel(by, this.i18n, this.knownRuleLabel, (uid) => {
      const user = this.appStore.currentUser();
      return user && uid === this.appStore.fbUser()?.uid ? getFullName(user.firstName, user.lastName) : '';
    });
  }

  private readonly knownRuleLabel = (id: string): string | undefined => (this.labels.rule as Record<string, () => string>)[id]?.();

  protected label<T extends string>(labels: Record<T, () => string>, value: T): string {
    return labels[value]?.() ?? value;
  }

  protected ruleLabel(ruleId: string): string {
    return securityRuleLabel(ruleId, this.i18n, this.knownRuleLabel);
  }

  protected async showActions(): Promise<void> {
    const e = this.event();
    if (!e) return;
    const options = createActionSheetOptions(this.i18n.detail_actions());
    this.addActionSheetButtons(options, availableSecurityActions(e, this.appStore.fbUser()?.uid));
    await this.executeActions(options);
  }

  private addActionSheetButtons(options: ActionSheetOptions, actions: SecurityOperatorAction[]): void {
    for (const action of actions) {
      options.buttons.push(createActionSheetButton(`security.${action}`, this.labels.action[action](), this.imgixBaseUrl, ACTION_ICONS[action]));
    }
    options.buttons.push(createActionSheetDivider());
    options.buttons.push(createActionSheetButton('cancel', this.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
    if (options.buttons.length === 1) options.buttons = [];
  }

  private async executeActions(options: ActionSheetOptions): Promise<void> {
    if (options.buttons.length === 0) return;
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    const name = String(data?.action ?? '');
    if (!name.startsWith('security.')) return;
    await this.run(name.slice('security.'.length) as SecurityOperatorAction);
  }

  /** Confirms where needed, asks for the note, calls `handleSecurityEvent` and toasts the outcome. */
  private async run(action: SecurityOperatorAction): Promise<void> {
    const e = this.event();
    if (!e) return;
    if (needsSecurityConfirm(action)) {
      const name = this.personName() || securityEventSubject(e);
      const text = action === 'allowOnce' ? this.i18n.confirm_allow_once()
        : action === 'forceLogout' ? this.i18n.confirm_force_logout() : this.i18n.confirm_disable_account();
      const country = getCountryName(e.country, this.i18nService.getActiveLang()) || e.country;
      const message = fill(text, { name, country });
      if (!await confirm(this.alertController, message, this.i18n.ok(), this.i18n.cancel(), true)) return;
    }
    let note: string | undefined;
    if (action === 'note') {
      note = await this.askNote();
      if (!note) return;
    }
    try {
      // disableAccount needs a fresh sign-in; undefined: cancelled, nothing was done
      const result = await this.stepUp.run(() => this.service.handle({ eventKey: e.okey, action, ...(note ? { note } : {}) }));
      if (!result) return;
      await showToast(this.toastController, this.i18n.result_done());
    } catch (error) {
      console.error('SecurityEventDetailModal.run', action, error);
      await showToast(this.toastController, this.i18n[securityActionErrorKey(error)]());
    }
  }

  private async askNote(): Promise<string | undefined> {
    // dynamic like the lock modal in the list store: one lib is loaded one way
    const { SecurityEventNoteModal } = await import('@okr/security-event-ui');
    const modal = await this.modalController.create({ component: SecurityEventNoteModal });
    await modal.present();
    const { data, role } = await modal.onDidDismiss<{ note: string }>();
    return role === 'confirm' && data?.note ? data.note : undefined;
  }
}
