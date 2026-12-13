import { Component, inject } from '@angular/core';
import { IonButton, IonCard, IonCardContent, IonCol, IonContent, IonGrid, IonRow, ModalController } from '@ionic/angular';

import { Header, openRulesModal } from '@okr/shared-ui';

import { QuizStore } from './quiz.store';

@Component({
  selector: 'okr-quiz-page',
  standalone: true,
  providers: [QuizStore],
  imports: [
    Header,
    IonContent, IonCard, IonCardContent, IonGrid, IonRow, IonCol, IonButton
  ],
  template: `
    <okr-header [i18n]="{ title: quizStore.i18n.title() }" [infoTitle]="quizStore.i18n.rules_title()" (infoClicked)="showRules()" />
    <ion-content>
      @for(question of quizStore.questions(); track question) {
        <ion-card>
          <ion-card-content>
            <ion-grid>
              <ion-row>
                <ion-col size="12"><h1>{{ question.question }}</h1></ion-col>
              </ion-row>
              <ion-row>
                @for(choice of question.choices; track choice) {
                  <ion-col size="6">
                    <ion-button (click)="quizStore.answer(question.id, choice.id)">{{ choice.text }}</ion-button>
                  </ion-col>
                }
              </ion-row>
              @if(question.status !== 'unanswered') {
                <ion-row>
                  @switch(question.status) {
                    @case ('correct') {
                      <ion-col size="12" color="green">{{ quizStore.i18n.correct() }}</ion-col>
                    }
                    @case ('incorrect') {
                      <ion-col size="12" color="red">{{ quizStore.i18n.incorrect() }}</ion-col>
                    }
                  }
                  <ion-col size="12">{{ question.explanation }}</ion-col>
                </ion-row>
              }
            </ion-grid>
          </ion-card-content>
        </ion-card>
      }
    </ion-content>
  `
})
export class QuizPage {
  // private readonly env = inject(ENV);
  //public id = input.required<string>();  
  //private readonly tenantId = this.env.tenantId;

  protected quizStore = inject(QuizStore);
  private readonly modalController = inject(ModalController);

  protected async showRules(): Promise<void> {
    const i18n = this.quizStore.i18n;
    await openRulesModal(this.modalController, i18n.rules_title(),
      [i18n.rules_goal(), i18n.rules_answer(), i18n.rules_end()]);
  }
}
