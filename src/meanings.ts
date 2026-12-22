import { markdownPreview } from "./card-markdown";

export const levels = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type Level = (typeof levels)[number];
export const isLevel = (value: unknown): value is Level => levels.some((level) => level === value);
export const meaningLimit = 32;

export type MeaningContent = {
  translations: string[];
  examples: string[];
  context?: string;
  level?: Level;
};
export type Meaning = MeaningContent & { id: string };
export type Suggestion = MeaningContent & {
  word: string;
  hint?: string;
  exampleTranslation?: string;
};

export const normalizeVocabulary = (value: string) =>
  markdownPreview(value).normalize("NFC").toLowerCase();

export function sameMeaning(a: MeaningContent, b: MeaningContent) {
  const accepted = new Set(a.translations.map(normalizeVocabulary));
  const offered = new Set(b.translations.map(normalizeVocabulary));
  if (![...offered].some((value) => accepted.has(value))) return false;
  // An overlap alone is inconclusive when both senses have different context
  // and each has a translation that the other does not.
  return !(
    a.context &&
    b.context &&
    normalizeVocabulary(a.context) !== normalizeVocabulary(b.context) &&
    [...offered].some((value) => !accepted.has(value)) &&
    [...accepted].some((value) => !offered.has(value))
  );
}

export const sameSuggestion = (a: Suggestion, b: Suggestion) =>
  normalizeVocabulary(a.word) === normalizeVocabulary(b.word) && sameMeaning(a, b);
