const PFX = '@shared/feature.ai_consent.';

export const AI_CONSENT_I18N_KEYS = {
  title:           PFX + 'title',
  intro:           PFX + 'intro',
  item_receipts:   PFX + 'item.receipts',
  item_questions:  PFX + 'item.questions',
  item_contracts:  PFX + 'item.contracts',
  item_translator: PFX + 'item.translator',
  item_drafts:     PFX + 'item.drafts',
  data:            PFX + 'data',
  choice:          PFX + 'choice',
  allow:           PFX + 'allow',
  decline:         PFX + 'decline',
  error:           PFX + 'error',
} satisfies Record<string, string>;
