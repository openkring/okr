import { Signal } from '@angular/core';

const PFX = '@games/quiz/feature.';

export const QUIZ_I18N_KEYS = {
  title:        PFX + 'title',

  // the result under an answered question
  correct:      PFX + 'result.correct',
  incorrect:    PFX + 'result.incorrect',

  // the rules
  rules_title:  PFX + 'rules.title',
  rules_goal:   PFX + 'rules.goal',
  rules_answer: PFX + 'rules.answer',
  rules_end:    PFX + 'rules.end',
} satisfies Record<string, string>;

export type QuizI18n = { [K in keyof typeof QUIZ_I18N_KEYS]: Signal<string> };
