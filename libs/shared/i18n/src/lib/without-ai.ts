/**
 * Main-bundle key of the note shown when a result was made without the AI assistant (Gemini blocked or
 * refusing): above the result in the marketing and web dialogs (and in the web alert when nothing was found),
 * as a toast for the contract summary and the bill draft. Lives here so every lib can reach it
 * without a dependency upward and the text is kept once.
 */
export const WITHOUT_AI_I18N_KEY = '@without_ai';

/** How long the note stays as a toast: two short sentences need more than the usual 3 seconds. */
export const WITHOUT_AI_TOAST_MS = 7000;
