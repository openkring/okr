import type { RagMessage, RagSource } from './index';
import { scopeFromPath, tenantIdFromPath } from './rag-config.util';

export const WITHOUT_AI_FOUND = 'Der KI-Assistent ist zurzeit ausgeschaltet. Diese Dokumente passen zu deiner Frage:';
export const WITHOUT_AI_NONE = 'Der KI-Assistent ist zurzeit ausgeschaltet. Ich habe kein passendes Dokument gefunden.';
/** The member has not agreed to Google AI (spec 1.179): the assistant is not off, it is off for them. */
export const WITHOUT_CONSENT_FOUND = 'Du hast KI von Google nicht erlaubt. Diese Dokumente passen zu deiner Frage:';
export const WITHOUT_CONSENT_NONE = 'Du hast KI von Google nicht erlaubt. Ich habe kein passendes Dokument gefunden.';

export interface SearchableDoc {
    title: string;
    description: string;
    tags: string;
    fullPath: string;
}

const MAX_HITS = 5;
const MIN_WORD_LENGTH = 4;
const STOP_WORDS = new Set(['welche', 'wann', 'lange', 'gilt', 'eine', 'einen', 'haben', 'kann', 'wird', 'sind']);

function str(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

/** Lower case, no diacritics (ä → a), ß → ss. */
function fold(text: string): string {
    return text.toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/\p{M}/gu, '');
}

function questionWords(question: string): string[] {
    const words = fold(question).split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= MIN_WORD_LENGTH && !STOP_WORDS.has(w));
    return [...new Set(words)];
}

function fileName(fullPath: string): string {
    return fullPath.split('/').pop() ?? '';
}

/**
 * Documents whose title, file name, description or tags contain a word of the question; best first, at most 5.
 * A word in the title or file name counts double.
 */
export function searchDocuments(question: string, docs: SearchableDoc[]): RagSource[] {
    const words = questionWords(question);
    if (words.length === 0) return [];
    const scored: { source: RagSource; score: number }[] = [];
    for (const doc of docs) {
        const fullPath = str(doc?.fullPath);
        if (fullPath === '') continue;
        const name = fileName(fullPath);
        const heading = fold(`${str(doc.title)} ${name}`);
        const rest = fold(`${str(doc.description)} ${str(doc.tags)}`);
        let score = 0;
        for (const word of words) {
            if (heading.includes(word)) score += 2;
            else if (rest.includes(word)) score += 1;
        }
        if (score > 0) scored.push({ source: { title: name, uri: fullPath }, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, MAX_HITS).map((s) => s.source);
}

/**
 * The tenant's own rag documents in the section's scope, so the fallback looks at what Gemini would.
 * `scope` is the section's normalized scope; undefined searches all of the tenant's assistant documents.
 */
export function docsInScope<T extends { fullPath: string }>(docs: T[], tenantId: string, scope: string | undefined): T[] {
    return docs.filter((doc) => {
        const fullPath = str(doc?.fullPath);
        if (tenantIdFromPath(fullPath) !== tenantId) return false;
        return scope === undefined || scopeFromPath(fullPath) === scope;
    });
}

function isFallbackAnswer(text: string): boolean {
    return text === WITHOUT_AI_NONE || text === WITHOUT_CONSENT_NONE || text.startsWith(WITHOUT_AI_FOUND) || text.startsWith(WITHOUT_CONSENT_FOUND);
}

/** The history without the answers given without Gemini and the questions they answered. */
export function withoutFallbackTurns(history: RagMessage[]): RagMessage[] {
    const kept: RagMessage[] = [];
    for (const message of history) {
        if (message?.role === 'model' && isFallbackAnswer(str(message.text))) {
            if (kept.length > 0 && kept[kept.length - 1].role === 'user') kept.pop();
            continue;
        }
        kept.push(message);
    }
    return kept;
}
