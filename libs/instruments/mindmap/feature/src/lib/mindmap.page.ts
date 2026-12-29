import { Component, computed, DestroyRef, effect, inject, input, viewChild } from '@angular/core';
import { IonContent, ViewWillLeave } from '@ionic/angular';

import { EmptyList, Header, Spinner } from '@okr/shared-ui';

import { MindmapCanvas, MindmapCommand, MindmapMove, MindmapRename } from '@okr/instruments-mindmap-ui';

import { MindmapStore } from './mindmap.store';

/** One mindmap on the whole page. Everybody who may view it sees it; the author and content managers edit it. */
@Component({
  selector: 'okr-mindmap-page',
  standalone: true,
  imports: [Header, EmptyList, Spinner, MindmapCanvas, IonContent],
  providers: [MindmapStore],
  styles: [`.map { position: absolute; inset: 0; }`],
  template: `
    <okr-header [i18n]="{ title: title() }" [actionIcon]="store.canEdit() ? 'cog' : ''" [actionTitle]="store.i18n.edit_label()" (actionClicked)="editDetails()" />
    <ion-content [scrollY]="false">
      @if (store.mindmap()) {
        <div class="map">
          <okr-mindmap-canvas
            [nodes]="store.nodes()"
            [i18n]="store.i18n"
            [readOnly]="!store.canEdit()"
            [canUndo]="store.canUndo()"
            [canRedo]="store.canRedo()"
            [selectedKey]="store.selectedKey()"
            (selectedKeyChange)="store.select($event)"
            (requested)="onCommand($event)"
            (renamed)="onRenamed($event)"
            (moved)="onMoved($event)"
          />
        </div>
      } @else if (isLoading()) {
        <okr-spinner />
      } @else {
        <okr-empty-list [message]="store.i18n.notFound()" />
      }
    </ion-content>
  `,
})
export class MindmapPage implements ViewWillLeave {
  protected readonly store = inject(MindmapStore);
  private readonly canvas = viewChild(MindmapCanvas);

  public readonly mindmapKey = input<string>(); // route :mindmapKey

  protected readonly title = computed(() => this.store.mindmap()?.name || this.store.i18n.mindmap());
  protected readonly isLoading = computed(() => this.store.mindmapResource.isLoading());

  constructor() {
    effect(() => this.store.setMindmapKey(this.mindmapKey() ?? ''));

    // closing the tab or switching the app: save what is still waiting
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') this.saveNow();
    };
    const onPageHide = (): void => this.saveNow();
    if (typeof window === 'undefined') return;
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    });
  }

  public ionViewWillLeave(): void {
    this.saveNow();
  }

  /** Saves at once, with the name that is still being typed. */
  private saveNow(): void {
    this.canvas()?.commitRename();
    void this.store.flush();
  }

  protected async onCommand(command: MindmapCommand): Promise<void> {
    switch (command) {
      case 'addChild': this.addNode('child'); return;
      case 'addSibling': this.addNode('sibling'); return;
      case 'toggle': this.store.toggle(); break;
      case 'undo': this.store.undo(); break;
      case 'redo': this.store.redo(); break;
      case 'delete': await this.store.deleteTopic(this.store.selectedKey()); break;
      case 'options': await this.store.editTopic(this.store.selectedKey()); break;
    }
    this.canvas()?.focus();
  }

  /** A new topic opens with its name field, ready to type. */
  private addNode(where: 'child' | 'sibling'): void {
    const key = this.store.addNode(where);
    if (key) this.canvas()?.startRename(key);
  }

  protected onRenamed({ key, name }: MindmapRename): void {
    this.store.rename(key, name);
  }

  protected onMoved({ key, parentKey, index }: MindmapMove): void {
    this.store.move(key, parentKey, index);
  }

  protected async editDetails(): Promise<void> {
    const mindmap = this.store.mindmap();
    if (mindmap) await this.store.edit(mindmap, !this.store.canEdit());
  }
}
