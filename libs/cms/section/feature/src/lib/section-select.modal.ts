import { Component, computed, inject, linkedSignal } from '@angular/core';
import { IonContent, IonItem, IonLabel, IonList, IonNote } from '@ionic/angular';

import { Header, Spinner } from '@okr/shared-ui';
import { dismissOverlay } from '@okr/shared-util-angular';

import { SectionStore } from './section.store';

/**
 * Modal to select an existing section (to add it to a page).
 */
@Component({
  selector: 'okr-section-select',
  standalone: true,
  imports: [ 
    Spinner, Header,
    IonContent, IonItem, IonList, IonLabel, IonNote
  ],
  providers: [SectionStore],
  styles: [`
    .section-meta { display: flex; flex-direction: column; align-items: flex-end; text-align: right; font-size: 0.75rem; }
  `],
  template: `
    <okr-header
      [searchTerm]="searchTerm()"
      (searchTermChange)="store.setSelSearchTerm($event)"
      [isSearchable]="true"
      [i18n]="{ title: store.i18n.select_label() }"
      [isModal]="true"
    />
    <ion-content>
      @if (isLoading()) {
        <okr-spinner />
      } @else {
        <ion-list>
          @for (section of filteredSections(); track section.okey) {
            <ion-item button detail="false" (click)="select(section.okey)">
              <ion-label>
                <h3>{{ section.title || section.name }}</h3>
                @if (section.subTitle) {
                  <p>{{ section.subTitle }}</p>
                }
              </ion-label>
              <ion-note slot="end" class="section-meta">
                <span>{{ section.type }}</span>
                <span>{{ section.okey }}</span>
              </ion-note>
            </ion-item>
          }
        </ion-list>
      }
    </ion-content>
  `
})
export class SectionSelectModal {
  protected store = inject(SectionStore);

  protected searchTerm = linkedSignal(() => this.store.selSearchTerm());
  protected filteredSections = computed(() => this.store.selFilteredSections() ?? []);
  protected isLoading = computed(() => this.store.isLoading());  
  
  constructor() {
    this.store.loadList();
  }

  protected select(sectionKey: string): Promise<boolean> {
    return dismissOverlay(this.store.modalController, sectionKey, 'confirm');
  }
}



