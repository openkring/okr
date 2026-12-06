import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActionSheetController, IonCard, IonCardContent, IonLabel, IonSegment, IonSegmentButton } from '@ionic/angular';

import { NgxEchartsDirective, provideEchartsCore } from 'ngx-echarts';

import type { EChartsOption } from 'echarts';

import { OrgchartConfig, OrgchartSection } from '@okr/shared-models';
import { OptionalCardHeader, Spinner } from '@okr/shared-ui';
import { createActionSheetButton, createActionSheetOptions } from '@okr/shared-util-angular';
import { hasRole } from '@okr/shared-util-core';
import { AvatarService } from '@okr/avatar-data-access';

import { OrgchartNodeComponent } from './orgchart-node';
import { OrgchartStore, OrgchartTreeNode } from './orgchart-section.store';

type ViewMode = 'accordion' | 'chart';

@Component({
  selector: 'okr-orgchart-section',
  standalone: true,
  providers: [
    provideEchartsCore({
      echarts: async () => {
        const [core, charts, rend] = await Promise.all([
          import('echarts/core'),
          import('echarts/charts'),
          import('echarts/renderers'),
        ]);
        core.use([charts.TreeChart, rend.CanvasRenderer]);
        return core;
      },
    }),
    OrgchartStore,
  ],
  imports: [
    OrgchartNodeComponent, Spinner, OptionalCardHeader,
    NgxEchartsDirective, FormsModule,
    IonCard, IonCardContent, IonSegment, IonSegmentButton, IonLabel,
  ],
  styles: [`
    ion-card { padding: 0; margin: 0; border: 0; box-shadow: none !important; }
    ion-card-content { padding: 0; }
    ion-segment { margin: 8px 0; }
    .chart { height: 480px; width: 100%; }
  `],
  template: `
    @if (isLoading()) {
      <okr-spinner />
    } @else {
      <ion-card>
        <okr-optional-card-header [intro]="section()?.intro" [introPosition]="section()?.introPosition" [title]="title()" [subTitle]="subTitle()" />
        <ion-card-content>
          <ion-segment [(ngModel)]="viewMode">
            <ion-segment-button value="accordion">
              <ion-label>{{ store.i18n.orgchart_accordion() }}</ion-label>
            </ion-segment-button>
            <ion-segment-button value="chart">
              <ion-label>{{ store.i18n.orgchart_chart() }}</ion-label>
            </ion-segment-button>
          </ion-segment>

          @if (viewMode() === 'accordion') {
            @if (rootNode(); as root) {
              <okr-orgchart-node
                [node]="root"
                [depth]="0"
                [showName]="showName()"
                [showAvatar]="showAvatar()"
                [display]="display()"
                [editMode]="isMemberAdmin()"
                (groupAction)="handleNodeClick($event)"
              />
            }
          } @else {
            @if (echartsOption(); as opt) {
              <div echarts [options]="opt" class="chart"
                (chartInit)="onChartInit($event)"
                (chartClick)="onChartNodeClick($event)"></div>
            }
          }
        </ion-card-content>
      </ion-card>
    }
  `,
})
export class OrgchartSectionComponent {
  protected readonly store = inject(OrgchartStore);
  private readonly actionSheetController = inject(ActionSheetController);

  public section = input<OrgchartSection>();
  public editMode = input(false);

  protected readonly title = computed(() => this.section()?.title);
  protected readonly subTitle = computed(() => this.section()?.subTitle);
  private readonly config = computed(() => this.section()?.properties as OrgchartConfig | undefined);
  protected readonly showName = computed(() => this.config()?.showName ?? true);
  protected readonly showAvatar = computed(() => this.config()?.showAvatar ?? true);
  protected readonly isLoading = computed(() => this.store.isLoading());
  protected readonly rootNode = computed(() => this.store.rootNode());
  protected readonly isAuthenticated = computed(() => this.store.appStore.isAuthenticated());
  protected readonly isMemberAdmin = computed(() => hasRole('memberAdmin', this.store.appStore.currentUser()));

  protected viewMode = signal<ViewMode>('accordion');

  protected readonly display = computed(() => this.config()?.display ?? 'vertical');
  private readonly orient = computed(() => this.display() === 'horizontal' ? 'LR' as const : 'TB' as const);

  protected readonly echartsOption = computed(() => {
    const treeData = this.store.treeData();
    if (!treeData) return undefined;
    return buildEchartsOption(treeData, this.orient(), this.showName(), this.showAvatar() ? this.avatarService : undefined);
  });

  private readonly avatarService = inject(AvatarService);
  private readonly imgixBaseUrl = this.store.appStore.env.services.imgixBaseUrl;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private chartInstance: any = null;

  constructor() {
    effect(() => {
      const config = this.config();
      if (config) {
        untracked(() => {
          this.store.setConfig(config.topElement, config.showName, config.display ?? 'vertical');
        });
      }
    });

    // Re-render with notMerge=true so ECharts fully resets layout and zoom
    // after structural changes (e.g. detaching a group).
    effect(() => {
      const opt = this.echartsOption();
      if (!opt || !this.chartInstance) return;
      untracked(() => {
        this.chartInstance.setOption(opt, true);
        this.chartInstance.resize();
      });
    });
  }

  protected onChartInit(instance: unknown): void {
    this.chartInstance = instance;
  }

  protected handleNodeClick(node: OrgchartTreeNode): void {
    if (this.isMemberAdmin()) {
      void this.showActions(node);
    } else if (this.isAuthenticated()) {
      void this.store.viewNode(node);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  protected onChartNodeClick(event: any): void {
    const okey = event?.data?.value as string | undefined;
    if (!okey) return;
    const root = this.store.rootNode();
    if (root?.okey === okey) { this.handleNodeClick(root); return; }
    const group = this.store.allGroups().find(g => g.okey === okey);
    if (group) this.handleNodeClick({ name: group.name, okey: group.okey, modelType: 'group', icon: group.icon, children: [] });
  }

  protected async showActions(node: OrgchartTreeNode): Promise<void> {
    const options = createActionSheetOptions(this.store.i18n.as_title());
    options.buttons = [
      createActionSheetButton('orgchart.addNewGroup', this.store.i18n.orgchart_group_add_new(), this.imgixBaseUrl, 'add-circle'),
      createActionSheetButton('orgchart.addExistingGroup', this.store.i18n.orgchart_group_add_existing(), this.imgixBaseUrl, 'search'),
      ...(node.modelType === 'group' ? [
        createActionSheetButton('orgchart.editGroup', this.store.i18n.orgchart_group_edit(), this.imgixBaseUrl, 'edit'),
        createActionSheetButton('orgchart.removeGroup', this.store.i18n.orgchart_group_remove(), this.imgixBaseUrl, 'trash'),
      ] : []),
      createActionSheetButton('cancel', this.store.i18n.cancel(), this.imgixBaseUrl, 'cancel'),
    ];
    const sheet = await this.actionSheetController.create(options);
    await sheet.present();
    const { data } = await sheet.onDidDismiss();
    if (!data?.action) return;
    switch (data.action) {
      case 'orgchart.addNewGroup':
        await this.store.addNewGroup(node.okey);
        break;
      case 'orgchart.addExistingGroup':
        await this.store.addExistingGroup(node.okey);
        break;
      case 'orgchart.editGroup':
        await this.store.editGroup(node);
        break;
      case 'orgchart.removeGroup':
        await this.store.removeGroup(node);
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface EChartsTreeNode {
  name: string;
  value: string;
  symbol: string;
  symbolSize: number;
  children: EChartsTreeNode[];
}

/** without an avatar service (`showAvatar` off) a node is a plain dot */
function toEchartsNode(node: OrgchartTreeNode, avatarService: AvatarService | undefined): EChartsTreeNode {
  const fallback = node.modelType === 'org' ? 'org' : node.icon;
  const url = avatarService?.getAvatarUrl(`${node.modelType}.${node.okey}`, fallback);
  return {
    name: node.name,
    value: node.okey,
    symbol: url ? `image://${url}` : 'circle',
    symbolSize: url ? 24 : 10,
    children: node.children.map(child => toEchartsNode(child, avatarService)),
  };
}

function buildEchartsOption(
  treeData: OrgchartTreeNode,
  orient: 'LR' | 'TB',
  showName: boolean,
  avatarService: AvatarService | undefined,
): EChartsOption {
  const labelPos = orient === 'LR' ? 'left' : 'top';
  const labelAlign = orient === 'LR' ? 'right' : 'center';
  const leavesLabelPos = orient === 'LR' ? 'right' : 'bottom';
  const leavesLabelAlign = orient === 'LR' ? 'left' : 'center';

  return {
    series: [
      {
        type: 'tree',
        data: [toEchartsNode(treeData, avatarService)],
        orient,
        layout: 'orthogonal',
        roam: true,
        initialTreeDepth: -1,
        expandAndCollapse: true,
        animationDuration: 350,
        animationDurationUpdate: 450,
        label: {
          show: showName,
          position: labelPos,
          verticalAlign: 'middle',
          align: labelAlign,
          fontSize: 12,
        },
        leaves: {
          label: {
            show: showName,
            position: leavesLabelPos,
            verticalAlign: 'middle',
            align: leavesLabelAlign,
          },
        },
        emphasis: { focus: 'descendant' },
        top: '5%',
        left: '7%',
        bottom: '5%',
        right: '20%',
      },
    ],
  };
}
