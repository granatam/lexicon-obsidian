import type { Library } from "./library";
import { normalizeVocabulary, sameMeaning, type MeaningContent } from "./meanings";

export type ImportCard = { word: string; meanings: MeaningContent[] };
export type ConfirmedCard = ImportCard & { reviewedOverlap: boolean };
export type ImportResult = {
  added: number;
  skipped: number;
  failures: { index: number; message: string }[];
};

// Keep senses separate. The order of synonyms or meanings doesn't distinguish cards.
function signature(meanings: MeaningContent[]) {
  return JSON.stringify(
    meanings
      .map((meaning) =>
        JSON.stringify([
          meaning.translations.map(normalizeVocabulary).sort(),
          normalizeVocabulary(meaning.context ?? ""),
        ]),
      )
      .sort(),
  );
}

export class ImportIndex {
  private words = new Map<string, { signature: string; meanings: MeaningContent[] }[]>();

  constructor(lib?: Library, language?: string) {
    if (!lib) return;
    const topics = new Set(
      lib.decks.filter((deck) => deck.language === language).map((deck) => deck.id),
    );
    for (const card of lib.cards) {
      if (!card.archived && topics.has(card.deck))
        this.add({ word: card.front, meanings: card.meanings });
    }
  }

  add({ word, meanings }: ImportCard) {
    const key = normalizeVocabulary(word);
    const group = this.words.get(key) ?? [];
    group.push({ signature: signature(meanings), meanings });
    this.words.set(key, group);
  }

  match({ word, meanings }: ImportCard) {
    const group = this.words.get(normalizeVocabulary(word));
    if (!group) return;
    const key = signature(meanings);
    if (group.some((entry) => entry.signature === key)) return "exact";
    if (group.some((entry) => entry.meanings.some((a) => meanings.some((b) => sameMeaning(a, b)))))
      return "possible";
  }
}

export function cleanCard(card: ImportCard): ImportCard {
  return {
    word: card.word.trim(),
    meanings: card.meanings.map(({ translations, examples, context, level }) => ({
      translations: translations.map((t) => t.trim()).filter(Boolean),
      examples: examples.map((e) => e.trim()).filter(Boolean),
      context: context?.trim() || undefined,
      level,
    })),
  };
}

export function completeCard(card: ImportCard) {
  return (
    !!card.word.trim() &&
    card.meanings.length > 0 &&
    card.meanings.every(({ translations }) => {
      const answers = translations.map(normalizeVocabulary).filter(Boolean);
      return !!translations[0]?.trim() && new Set(answers).size === answers.length;
    })
  );
}
