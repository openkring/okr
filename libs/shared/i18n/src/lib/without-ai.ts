/**
 * Main-bundle key of the note shown when a result was made without the AI assistant (Gemini blocked or
 * refusing): above the result in the marketing and web dialogs (and in the web alert when nothing was found),
 * as a toast for the contract summary and the bill draft. Lives here so every lib can reach it
 * without a dependency upward and the text is kept once.
 */
export const WITHOUT_AI_I18N_KEY = '@without_ai';

/** The same note for a member who has not allowed Google's AI: nothing is switched off, it is their own choice. */
export const WITHOUT_AI_CONSENT_I18N_KEY = '@without_ai_consent';

/** @param aiAllowed the member's own consent, as `AiConsentService.ensure()` returned it */
export function withoutAiI18nKey(aiAllowed: boolean): string {
  return aiAllowed ? WITHOUT_AI_I18N_KEY : WITHOUT_AI_CONSENT_I18N_KEY;
}

/** How long the note stays as a toast: two short sentences need more than the usual 3 seconds. */
export const WITHOUT_AI_TOAST_MS = 7000;
