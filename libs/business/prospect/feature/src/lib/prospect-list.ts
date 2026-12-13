import { Component, computed, inject, input } from '@angular/core';
import {
  ActionSheetController, ActionSheetOptions, IonButton, IonButtons, IonChip, IonCol, IonContent, IonGrid, IonHeader, IonIcon,
  IonLabel, IonMenuButton, IonRow, IonTitle, IonToolbar,
} from '@ionic/angular';

import { PARTNER_SEGMENTS, PartnerSegment, ProspectModel, ProspectStage } from '@okr/shared-models';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { EmptyList, ListFilter, Spinner } from '@okr/shared-ui';
import { AlertService, createActionSheetButton, createActionSheetDivider, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasRole } from '@okr/shared-util-core';

import { isAgentAllowed, isDue, isStageChangeable, prospectStage } from '@okr/business-prospect-util';

import { ProspectBoard } from './prospect-board';
import { ProspectUserChart } from './prospect-user-chart';
import { ProspectEffortChart } from './prospect-effort-chart';
import { ProspectState, ProspectStore } from './prospect.store';

const SEGMENTS: readonly PartnerSegment[] = PARTNER_SEGMENTS;

/**
 * The prospect pipeline (spec 1.192 §5.5) on top of the lead pool (C5), bkaiser-side in tenant `kring`.
 *
 * Two axes: `status` is the pool state (server-owned: claimed, converted, withdrawn), `stage` the
 * sales stage the owner works. The chips filter by stage (with counts), «Fällig» lists the due next
 * steps oldest first, and a second chip row narrows by segment.
 *
 * The pool rules still hold: a claim, a release and a conversion never happen here (C5 §7 —
 * conversion is observed, never self-declared). A consent revocation does, and it stays the one
 * action on a withdrawn lead's neighbours: a withdrawn lead gets no action at all, and an archived
 * or withdrawn one never reaches the agent (`isAgentAllowed`).
 *
 * No `:contextMenuName`: the two list-level actions (a new lead, «Newsletter entwerfen») are toolbar
 * buttons. A context menu would mean a menu document in Firestore per tenant for two entries.
 *
 * The contact details are **not** on this screen. They live in `addresses` under
 * `parentKey = 'prospect.<okey>'` and show on the prospect page only.
 */
@Component({
  selector: 'okr-prospect-list',
  standalone: true,
  imports: [
    SvgIconPipe, PrettyDatePipe,
    Spinner, ListFilter, EmptyList, ProspectBoard, ProspectUserChart, ProspectEffortChart,
    IonToolbar, IonHeader, IonButtons, IonButton, IonIcon, IonTitle, IonMenuButton,
    IonContent, IonGrid, IonRow, IonCol, IonLabel, IonChip,
  ],
  providers: [ProspectStore],
  styles: [`
    .chips { padding: 4px 8px; overflow-x: auto; white-space: nowrap; }
    .due { color: var(--ion-color-danger); }
    ion-row { cursor: pointer; }
  `],
  template: `
    <ion-header>
      <ion-toolbar color="secondary">
        <ion-buttons slot="start"><ion-menu-button /></ion-buttons>
        <ion-title>{{ filteredCount() }}/{{ prospectsCount() }} {{ store.i18n.plural() }}</ion-title>
        @if(!readOnly()) {
          <ion-buttons slot="end">
            <!-- admin only (the surrounding readOnly check is "not an admin"). The two tenant lists (stages, sources) open in the category editor; no menu document needed for two entries -->
            <ion-button (click)="store.editCategory('prospect_stage')" [title]="store.i18n.as_edit_stages()" [attr.aria-label]="store.i18n.as_edit_stages()">
              <ion-icon slot="icon-only" src="{{ 'flag' | svgIcon }}" />
            </ion-button>
            <ion-button (click)="store.editCategory('prospect_source')" [title]="store.i18n.as_edit_sources()" [attr.aria-label]="store.i18n.as_edit_sources()">
              <ion-icon slot="icon-only" src="{{ 'globe' | svgIcon }}" />
            </ion-button>
            @if(store.isPlatform()) {
              <ion-button (click)="store.draftNewsletter()" [title]="store.i18n.as_draft_newsletter()" [attr.aria-label]="store.i18n.as_draft_newsletter()">
                <ion-icon slot="icon-only" src="{{ 'sparkles' | svgIcon }}" />
              </ion-button>
            }
            <ion-button (click)="toggleView()" [title]="isBoard() ? store.i18n.board_view_list() : store.i18n.board_view_board()"
                        [attr.aria-label]="isBoard() ? store.i18n.board_view_list() : store.i18n.board_view_board()">
              <ion-icon slot="icon-only" src="{{ (isBoard() ? 'list' : 'board') | svgIcon }}" />
            </ion-button>
            <ion-button (click)="store.add()" [title]="store.i18n.add()">
              <ion-icon slot="icon-only" src="{{ 'add' | svgIcon }}" />
            </ion-button>
          </ion-buttons>
        }
      </ion-toolbar>
      <okr-list-filter (searchTermChanged)="store.setSearchTerm($event)" />

      @if(!isBoard()) {
      <div class="chips">
        <ion-chip [outline]="stageFilter() !== 'all'" color="primary" (click)="setStageFilter('all')">
          {{ store.i18n.filter_all() }}
        </ion-chip>
        <ion-chip [outline]="stageFilter() !== 'due'" color="danger" (click)="setStageFilter('due')">
          {{ store.i18n.filter_due() }} ({{ store.dueCount() }})
        </ion-chip>
        @for(stage of stages(); track stage.key) {
          <ion-chip [outline]="stageFilter() !== stage.key" color="primary" (click)="setStageFilter(stage.key)">
            {{ stage.label }} ({{ store.stageCounts()[stage.key] }})
          </ion-chip>
        }
        @if(store.isPlatform()) {
          <ion-chip [outline]="stageFilter() !== 'withdrawn'" color="medium" (click)="setStageFilter('withdrawn')">
            {{ store.i18n.filter_withdrawn() }}
          </ion-chip>
        }
      </div>
      }
      <div class="chips">
        <ion-chip [outline]="segmentFilter() !== 'all'" color="secondary" (click)="store.setSegmentFilter('all')">
          {{ store.i18n.filter_segment_all() }}
        </ion-chip>
        @for(segment of segments; track segment) {
          <ion-chip [outline]="segmentFilter() !== segment" color="secondary" (click)="store.setSegmentFilter(segment)">
            {{ store.segmentLabel(segment) }}
          </ion-chip>
        }
      </div>

      @if(!isBoard()) {
      <ion-toolbar color="primary" class="ion-hide-sm-down">
        <ion-grid>
          <ion-row>
            <ion-col size="5" size-md="4"><ion-label><strong>{{ store.i18n.header_name() }}</strong></ion-label></ion-col>
            <ion-col size="2" class="ion-hide-md-down"><ion-label><strong>{{ store.i18n.header_segment() }}</strong></ion-label></ion-col>
            <ion-col size="3" size-md="2"><ion-label><strong>{{ store.i18n.header_stage() }}</strong></ion-label></ion-col>
            <ion-col size="4" size-md="3"><ion-label><strong>{{ store.i18n.header_next_step() }}</strong></ion-label></ion-col>
            @if(store.isPlatform()) {
              <ion-col size="1" class="ion-hide-md-down"><ion-label><strong>{{ store.i18n.header_partner() }}</strong></ion-label></ion-col>
            }
          </ion-row>
        </ion-grid>
      </ion-toolbar>
      }
    </ion-header>

    <ion-content>
      @if(store.isPlatform()) {
        <okr-prospect-user-chart [i18n]="store.i18n" />
        <okr-prospect-effort-chart [i18n]="store.i18n" [prospects]="store.allProspects()" />
      }
      @if(store.isLoading()) {
        <okr-spinner />
      } @else if(isBoard()) {
        <okr-prospect-board />
      } @else if(filteredCount() === 0) {
        <okr-empty-list [message]="store.i18n.empty()" />
      } @else {
        <ion-grid>
          @for(prospect of store.filteredProspects(); track prospect.okey) {
            <ion-row (click)="showActions(prospect)">
              <ion-col size="5" size-md="4">
                <ion-label>{{ prospect.name }}<br /><small>{{ prospect.contactName }}</small></ion-label>
              </ion-col>
              <ion-col size="2" class="ion-hide-md-down"><ion-label>{{ store.segmentLabel(prospect.segment) }}</ion-label></ion-col>
              <ion-col size="3" size-md="2">
                @if(store.isPlatform() && prospect.status === 'withdrawn') {
                  <ion-label color="medium">{{ store.statusLabel(prospect.status) }}</ion-label>
                } @else {
                  <ion-label [color]="stageColor(prospect)">{{ stageLabels()[stageOf(prospect)] }}</ion-label>
                }
              </ion-col>
              <ion-col size="4" size-md="3">
                <ion-label [class.due]="isDue(prospect)">
                  {{ prospect.nextStep }}
                  @if(prospect.nextStepDate) { <br /><small>{{ prospect.nextStepDate | prettyDate }}</small> }
                </ion-label>
              </ion-col>
              @if(store.isPlatform()) {
                <ion-col size="1" class="ion-hide-md-down"><ion-label><small>{{ store.partnerName(prospect.claimedByPartnerKey) }}</small></ion-label></ion-col>
              }
            </ion-row>
          }
        </ion-grid>
      }
    </ion-content>
  `,
})
export class ProspectList {
  protected readonly store = inject(ProspectStore);
  private readonly actionSheetController = inject(ActionSheetController);
  private readonly alertService = inject(AlertService);

  public readonly listId = input('all');

  /** visible stages in the tenant's order; a hidden stage still shows on the leads that sit in it */
  protected readonly stages = computed(() => this.store.stageOptionList().filter(o => !o.hidden));
  protected readonly segments = SEGMENTS;

  protected readonly filteredCount = computed(() => this.store.filteredProspects().length);
  protected readonly prospectsCount = computed(() => this.store.prospects().length);
  protected readonly currentUser = computed(() => this.store.currentUser());
  protected readonly readOnly = computed(() => !hasRole('admin', this.currentUser()));
  protected readonly stageFilter = computed(() => this.store.stageFilter());
  protected readonly segmentFilter = computed(() => this.store.segmentFilter());
  protected readonly stageLabels = computed(() => this.store.stageLabels());
  protected readonly isBoard = computed(() => this.store.view() === 'board');

  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  protected toggleView(): void {
    this.store.setView(this.isBoard() ? 'list' : 'board');
  }

  protected setStageFilter(filter: ProspectState['stageFilter']): void {
    this.store.setStageFilter(filter);
  }

  protected stageOf(p: ProspectModel): ProspectStage {
    return prospectStage(p);
  }

  protected isDue(p: ProspectModel): boolean {
    return isDue(p);
  }

  protected stageColor(p: ProspectModel): string {
    const stage = prospectStage(p);
    return this.store.stageOptionList().find(o => o.key === stage)?.color ?? 'dark';
  }


  protected async showActions(prospect: ProspectModel): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    this.addActionSheetButtons(options, prospect);
    await this.executeActions(options, prospect);
  }

  /** Fixed order: Öffnen, Stufe, Nächster Schritt · agent actions · Bearbeiten, Widerrufen · Abbrechen. */
  private addActionSheetButtons(options: ActionSheetOptions, prospect: ProspectModel): void {
    // not an admin, or already revoked → nothing this screen offers
    if (this.readOnly() || prospect.status === 'withdrawn') return;
    options.buttons.push(createActionSheetButton('prospect.open', this.store.i18n.as_open(), this.imgixBaseUrl, 'eye-on'));
    const live = isAgentAllowed(prospect);
    if (live) {
      // any live lead may change its stage, a converted one included
      if (isStageChangeable(prospect)) {
        options.buttons.push(createActionSheetButton('prospect.stage', this.store.i18n.as_stage(), this.imgixBaseUrl, 'flag'));
      }
      options.buttons.push(createActionSheetButton('prospect.nextStep', this.store.i18n.as_next_step(), this.imgixBaseUrl, 'alarm'));
      // agent actions and Versand need the platform's newsletter flows and quota
      if (this.store.isPlatform()) {
        options.buttons.push(createActionSheetDivider());
        options.buttons.push(createActionSheetButton('prospect.summarize', this.store.i18n.as_summarize(), this.imgixBaseUrl, 'sparkles'));
        options.buttons.push(createActionSheetButton('prospect.followUp', this.store.i18n.as_follow_up(), this.imgixBaseUrl, 'mail'));
        options.buttons.push(createActionSheetButton('prospect.newsletter', this.store.i18n.as_newsletter(), this.imgixBaseUrl, 'mail'));
        options.buttons.push(createActionSheetButton('prospect.website', this.store.i18n.as_website(), this.imgixBaseUrl, 'globe'));
      }
      options.buttons.push(createActionSheetDivider());
      options.buttons.push(createActionSheetButton('prospect.edit', this.store.i18n.as_edit(), this.imgixBaseUrl, 'edit'));
    }
    // revoking withdraws the claim and tells the partner: platform only
    if (this.store.isPlatform()) {
      options.buttons.push(createActionSheetButton('prospect.revoke', this.store.i18n.as_revoke(), this.imgixBaseUrl, 'trash'));
    }
    options.buttons.push(createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'));
  }

  private async executeActions(options: ActionSheetOptions, prospect: ProspectModel): Promise<void> {
    if (options.buttons.length === 0) return;
    const actionSheet = await this.actionSheetController.create(options);
    await actionSheet.present();
    const { data } = await actionSheet.onDidDismiss();
    if (!data) return;
    switch (data.action) {
      case 'prospect.open':      await this.store.openPage(prospect); break;
      case 'prospect.stage':     await this.store.chooseStage(prospect); break;
      // the edit modal holds the next step and its date together; a second form for two fields would duplicate it
      case 'prospect.nextStep':  await this.store.edit(prospect); break;
      case 'prospect.summarize': await this.store.summarize(prospect); break;
      case 'prospect.followUp':  await this.store.draftFollowUp(prospect); break;
      case 'prospect.newsletter': await this.store.inviteToNewsletter(prospect); break;
      case 'prospect.website':   await this.store.enrichFromWebsite(prospect); break;
      case 'prospect.edit':      await this.store.edit(prospect); break;
      case 'prospect.revoke':    await this.store.revoke(prospect); break;
      case 'cancel': break;
      default: this.alertService.error(`ProspectList.showActions: unknown action ${data.action}`);
    }
  }
}
