import { CdkDrag, CdkDragDrop, CdkDropList, CdkDropListGroup } from '@angular/cdk/drag-drop';
import { Component, computed, inject, signal } from '@angular/core';
import { IonBadge, IonIcon, IonLabel } from '@ionic/angular';

import { ProspectModel, ProspectStage } from '@okr/shared-models';
import { PrettyDatePipe, SvgIconPipe } from '@okr/shared-pipes';
import { SIZE_MD } from '@okr/shared-constants';

import { canDrag, isDue, ProspectBoardColumn } from '@okr/business-prospect-util';
import { ProspectStore } from './prospect.store';

/** On a phone these two columns start collapsed behind their header (as the task board does). */
const COLLAPSED_ON_PHONE: readonly ProspectStage[] = ['customer', 'lost'];

/**
 * The Kanban board of the prospect pipeline: a *view* over the leads the ProspectStore already
 * filters (search, segment), one column per stage. Dropping a card calls `chooseStageTo`; the
 * board re-renders from the store, so a cancelled `lost` modal leaves the card where it was.
 *
 * It injects the ProspectStore **provided by its parent** (ProspectList) — no `providers` array.
 * The card shows nothing partner-, claim- or status-related, so it is the same on every tenant.
 */
@Component({
  selector: 'okr-prospect-board',
  standalone: true,
  imports: [SvgIconPipe, PrettyDatePipe, CdkDropListGroup, CdkDropList, CdkDrag, IonIcon, IonLabel, IonBadge],
  styles: [`
    .board { display: flex; gap: 12px; padding: 12px; overflow-x: auto; align-items: flex-start; height: 100%; }
    .column { flex: 0 0 260px; display: flex; flex-direction: column; background: var(--ion-color-light); border-radius: 8px; border-top: 3px solid var(--column-accent); }
    .column.collapsed { flex: 0 0 56px; }
    .column-header { display: flex; align-items: center; gap: 6px; padding: 8px 10px; cursor: pointer; }
    .column-header .title { flex: 1; font-weight: 600; font-size: 0.9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .column.collapsed .title { display: none; }
    .cards { flex: 1; min-height: 60px; padding: 0 8px 8px; overflow-y: auto; }
    .card { background: var(--ion-background-color); border: 1px solid var(--ion-color-step-150, #e0e0e0); border-radius: 6px; padding: 8px; margin-bottom: 8px; cursor: pointer; }
    .card.cdk-drag-disabled { cursor: pointer; opacity: 0.75; }
    .card-name { font-size: 0.9rem; font-weight: 600; }
    .card-meta { display: block; margin-top: 4px; font-size: 0.75rem; color: var(--ion-color-medium); }
    .card-meta.due { color: var(--ion-color-danger); }
    .empty { padding: 8px; font-size: 0.8rem; color: var(--ion-color-medium); }
    .cdk-drag-preview { box-shadow: 0 5px 5px -3px rgba(0,0,0,.2), 0 8px 10px 1px rgba(0,0,0,.14); }
    .cdk-drag-placeholder { opacity: 0.4; }
    .cdk-drop-list-dragging .card:not(.cdk-drag-placeholder) { transition: transform 200ms cubic-bezier(0, 0, 0.2, 1); }
  `],
  template: `
    <div class="board" cdkDropListGroup>
      @for(column of columns(); track column.stage.key) {
        <div class="column" [class.collapsed]="isCollapsed(column.stage.key)"
             [style.--column-accent]="'var(--ion-color-' + column.stage.color + ', var(--ion-color-medium))'">
          <div class="column-header" role="button" tabindex="0" [attr.aria-expanded]="!isCollapsed(column.stage.key)"
               (click)="toggleColumn(column.stage.key)"
               (keydown.enter)="toggleColumn(column.stage.key)" (keydown.space)="$event.preventDefault(); toggleColumn(column.stage.key)"
               [title]="store.i18n.board_toggle_column()" [attr.aria-label]="column.stage.label + ' (' + column.prospects.length + ')'">
            <ion-icon src="{{ column.stage.icon | svgIcon }}" />
            <span class="title">{{ column.stage.label }}</span>
            <ion-badge color="medium">{{ column.prospects.length }}</ion-badge>
          </div>
          @if(!isCollapsed(column.stage.key)) {
            <div class="cards" cdkDropList [cdkDropListData]="column" (cdkDropListDropped)="onDrop($event)">
              @if(column.prospects.length === 0) {
                <div class="empty">{{ store.i18n.board_empty() }}</div>
              }
              @for(prospect of column.prospects; track prospect.okey) {
                <!-- cdkDragDisabled guards a future filter change: today every card shown is draggable (canDrag) -->
                <div class="card" cdkDrag [cdkDragData]="prospect" [cdkDragDisabled]="!canDrag(prospect)"
                     (click)="store.openPage(prospect)">
                  <ion-label class="card-name">{{ prospect.name }}</ion-label>
                  <span class="card-meta">{{ store.segmentLabel(prospect.segment) }}</span>
                  @if(prospect.contactName) {
                    <span class="card-meta">{{ prospect.contactName }}</span>
                  }
                  @if(prospect.nextStepDate) {
                    <span class="card-meta" [class.due]="isDue(prospect)">{{ prospect.nextStepDate | prettyDate }}</span>
                  }
                </div>
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class ProspectBoard {
  protected readonly store = inject(ProspectStore);   // provided by the parent (ProspectList) — do NOT re-provide

  protected readonly columns = computed(() => this.store.boardColumns());

  private readonly collapsed = signal<ReadonlySet<ProspectStage>>(
    new Set(typeof window !== 'undefined' && window.innerWidth < SIZE_MD ? COLLAPSED_ON_PHONE : []));

  protected isCollapsed(stage: ProspectStage): boolean {
    return this.collapsed().has(stage);
  }

  protected toggleColumn(stage: ProspectStage): void {
    const next = new Set(this.collapsed());
    if (!next.delete(stage)) next.add(stage);
    this.collapsed.set(next);
  }

  protected canDrag(p: ProspectModel): boolean {
    return canDrag(p);
  }

  protected isDue(p: ProspectModel): boolean {
    return isDue(p);
  }

  /** The store writes (or opens the `lost` modal); the board re-renders from the store, so nothing is moved here. */
  protected async onDrop(event: CdkDragDrop<ProspectBoardColumn>): Promise<void> {
    const prospect = event.item.data as ProspectModel;
    const to = event.container.data.stage.key;
    if (event.previousContainer === event.container) return;   // same column: no stage change
    await this.store.chooseStageTo(prospect, to);
  }
}
