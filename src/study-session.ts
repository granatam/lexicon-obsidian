import type { Item } from "./library";
import type { Card } from "./codec";
import { markdownPreview } from "./card-markdown";

export type StudyPresentation = "flashcards" | "type";
export type PromptDirection = "forward" | "reverse";
export type StudyDirection = PromptDirection | "mixed";
export type SessionOptions = { mode: StudyPresentation; direction: StudyDirection };
export type SessionEntry = { item: Item; direction: PromptDirection };

export const defaultSessionOptions: SessionOptions = { mode: "flashcards", direction: "forward" };

export function normalizeAnswer(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFC");
}

export function translationPrompt(card: Card) {
  return card.structured ? card.meanings[0].translations[0] : card.back;
}

export function acceptedAnswers(
  card: Card,
  direction: PromptDirection,
  peers: readonly Card[] = [],
): string[] {
  if (direction === "forward")
    return card.meanings.flatMap(({ translations }) => translations.map(markdownPreview));
  const translation = normalizeAnswer(markdownPreview(translationPrompt(card)));
  return [
    markdownPreview(card.front),
    ...peers
      .filter(
        (peer) =>
          peer.id !== card.id &&
          acceptedAnswers(peer, "forward").some(
            (answer) => normalizeAnswer(answer) === translation,
          ),
      )
      .map((peer) => markdownPreview(peer.front)),
  ];
}

export function matchesAnswer(value: string, accepted: readonly string[]) {
  const normalized = normalizeAnswer(value);
  return !!normalized && accepted.some((answer) => normalizeAnswer(answer) === normalized);
}

export function answerHint(expected: string, custom?: string) {
  const answer = normalizeAnswer(expected);
  const characters = Array.from(expected.trim().normalize("NFC"));
  if (custom) {
    const clue = normalizeAnswer(custom);
    if (clue !== answer && (characters.length <= 1 || !clue.includes(answer))) return custom;
  }
  return characters.length > 1 ? `${characters[0]}…` : undefined;
}

export function snapshotEntries(
  items: readonly Item[],
  direction: StudyDirection,
  random = Math.random,
): SessionEntry[] {
  const entries = items.map(
    (item) =>
      ({
        item,
        direction: direction === "mixed" ? (random() < 0.5 ? "forward" : "reverse") : direction,
      }) satisfies SessionEntry,
  );
  if (
    direction === "mixed" &&
    entries.length > 1 &&
    entries.every((entry) => entry.direction === entries[0].direction)
  ) {
    const index = Math.floor(random() * entries.length);
    entries[index].direction = entries[index].direction === "forward" ? "reverse" : "forward";
  }
  return entries;
}
