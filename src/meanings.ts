import { markdownPreview } from "./card-markdown";
import type { Level } from "./languages";
export const meaningLimit = 32;
export const translationLimit = 8;
export const exampleLimit = 6;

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

export function uniqueTranslations(translations: readonly string[]) {
  const seen = new Set<string>();
  return translations.filter((translation) => {
    const key = normalizeVocabulary(translation);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function cleanMeaning({
  translations,
  examples,
  context,
  level,
}: MeaningContent): MeaningContent {
  return {
    translations: translations.map((t) => t.trim()).filter(Boolean),
    examples: examples.map((e) => e.trim()).filter(Boolean),
    context: context?.trim() || undefined,
    level,
  };
}

// Drafts may have blank extra rows. The primary translation is required.
export function completeMeaning({ translations }: MeaningContent) {
  const answers = translations.map(normalizeVocabulary).filter(Boolean);
  return !!translations[0]?.trim() && new Set(answers).size === answers.length;
}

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

export function suggestionIndex(entries: readonly Suggestion[]) {
  const byWord = new Map<string, Suggestion[]>();
  for (const entry of entries) {
    const key = normalizeVocabulary(entry.word);
    const list = byWord.get(key) ?? [];
    list.push(entry);
    byWord.set(key, list);
  }
  return (entry: Suggestion) =>
    byWord.get(normalizeVocabulary(entry.word))?.some((other) => sameMeaning(entry, other)) ??
    false;
}
