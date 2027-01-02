import type { Card } from "./codec";
import {
  cleanMeaning,
  completeMeaning,
  normalizeVocabulary,
  sameMeaning,
  type MeaningContent,
} from "./meanings";

type ImportCard = { word: string; meanings: MeaningContent[]; hint?: string };
export const importLimit = 1000;
export type ConfirmedCard = ImportCard &
  ({ topicId: string; newTopic?: never } | { topicId?: never; newTopic: string }) & {
    reviewedOverlap: boolean;
  };
export type ImportResult = {
  added: number;
  addedTopics: string[];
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

  constructor(cards: readonly Card[] = []) {
    for (const card of cards) this.add({ word: card.front, meanings: card.meanings });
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
  const hint = card.hint?.trim();
  return {
    word: card.word.trim(),
    meanings: card.meanings.map(cleanMeaning),
    ...(hint ? { hint } : {}),
  };
}

export function completeCard(card: ImportCard) {
  return !!card.word.trim() && card.meanings.length > 0 && card.meanings.every(completeMeaning);
}
