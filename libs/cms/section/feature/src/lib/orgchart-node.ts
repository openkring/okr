import { Component, computed, inject, input, output, signal } from '@angular/core';
import { IonIcon, IonItem, IonLabel, IonList } from '@ionic/angular';

import { ImgDirective } from '@okr/shared-ui';
import { AvatarPipe } from '@okr/avatar-ui';
import { SvgIconPipe } from '@okr/shared-pipes';
import { isOrgchartBlocked, nextOrgchartVisitedKeys } from '@okr/cms-section-util';

import { OrgchartStore, OrgchartTreeNode } from './orgchart-section.store';

/**
 * Recursive accordion node for the orgchart section.
 * Injects OrgchartStore directly so every node in the tree reacts to the same
 * live allGroups() signal without prop-drilling.
 * Tapping the icon or name always emits groupAction so the parent can open the ActionSheet.
 */
@Component({
  selector: 'okr-orgchart-node',
  standalone: true,
  imports: [
    ImgDirective, OrgchartNodeComponent,
    AvatarPipe, SvgIconPipe,
    IonList, IonItem, IonIcon, IonLabel,
  ],
  styles: [`
    .node-item { --padding-start: 0; }
    ion-icon { font-size: 24px; width: 24px; height: 24px; cursor: pointer; }
    ion-img  { width: 24px; height: 24px; cursor: pointer; }
    .expand-icon { font-size: 16px; width: 16px; height: 16px; }
    .children-horizontal { display: flex; flex-wrap: wrap; gap: 4px; }
  `],
  template: `
    <ion-item class="node-item" [style.paddingLeft]="indent()" lines="none">
      <!-- collapse/expand chevron — only rendered when children exist -->
      @if (children().length > 0) {
        <ion-icon
          slot="start"
          [src]="(expanded() ? 'chevron-down' : 'chevron-forward') | svgIcon"
          class="expand-icon"
          (click)="toggleExpand($event)"
        />
      } @else {
        <!-- spacer keeps alignment consistent for leaf nodes -->
        <span slot="start" class="expand-icon" style="display:inline-block"></span>
      }

      <!-- avatar — org uses 'org.okey | avatar' with fallback 'org'; group uses 'group.okey | avatar' with fallback group.icon -->
      @if (!showAvatar()) {
        <!-- no picture: the name alone -->
      } @else if (node().modelType === 'org') {
        <img okrImg
          slot="start"
          alt=""
          [src]="('org.' + node().okey) | avatar:'org'"
          (click)="onGroupClick($event)"
        />
      } @else {
        <img okrImg
          slot="start"
          alt=""
          [src]="('group.' + node().okey) | avatar:node().icon"
          (click)="onGroupClick($event)"
        />
      }

      @if (showName()) {
        <ion-label (click)="onGroupClick($event)">{{ node().name }}</ion-label>
      }
    </ion-item>

    @if (expanded() && children().length > 0) {
      <ion-list lines="none" [class.children-horizontal]="display() === 'horizontal'">
        @for (child of children(); track child.okey) {
          <okr-orgchart-node
            [node]="child"
            [depth]="display() === 'horizontal' ? 0 : depth() + 1"
            [showName]="showName()"
            [showAvatar]="showAvatar()"
            [display]="display()"
            [editMode]="editMode()"
            [visitedKeys]="path()"
            (groupAction)="groupAction.emit($event)"
          />
        }
      </ion-list>
    }
  `,
})
export class OrgchartNodeComponent {
  private readonly orgchartStore = inject(OrgchartStore);

  public node = input.required<OrgchartTreeNode>();
  public depth = input(0);
  public showName = input(true);
  public showAvatar = input(true);
  public display = input<'vertical' | 'horizontal'>('vertical');
  public editMode = input(false);
  /** Ancestor okeys already rendered on the current path, including this node's own — guards against a circular parentKey chain. */
  public visitedKeys = input<ReadonlySet<string>>(new Set<string>());

  /** Emits the tapped node so the parent OrgchartSectionComponent can open the ActionSheet. */
  public groupAction = output<OrgchartTreeNode>();

  protected expanded = signal(true);

  /** This node's ancestor path, to hand down to children so a cycle is detected before it recurses forever. */
  protected path = computed(() => nextOrgchartVisitedKeys(this.visitedKeys(), this.node().okey));

  /** Direct children of this node, live-computed from the shared store signal, excluding cycles and depth-capped nodes. */
  protected children = computed(() =>
    this.orgchartStore.allGroups()
      .filter(g => g.parentKey === this.node().okey && !isOrgchartBlocked(this.path(), g.okey, this.depth()))
      .map(g => ({ name: g.name, okey: g.okey, modelType: 'group' as const, icon: g.icon, children: [] }))
  );
  protected indent = computed(() => `${this.depth() * 20}px`);

  protected toggleExpand(event: Event): void {
    event.stopPropagation();
    this.expanded.update(v => !v);
  }

  protected onGroupClick(event: Event): void {
    event.stopPropagation();
    this.groupAction.emit(this.node());
  }
}
