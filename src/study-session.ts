import { sameItem, studyItems, type Item, type StudyMode, type StudyQueue } from "./library";
import type { Card, ReviewPresentation } from "./codec";
import { markdownPreview } from "./card-markdown";

type PromptDirection = ReviewPresentation["direction"];
export const sessionSizes = [10, 25, 50, 100, "All"] as const;
export type SessionOptions = {
  mode: ReviewPresentation["mode"];
  direction: PromptDirection | "mixed";
  vocabulary: StudyMode;
  size: (typeof sessionSizes)[number];
};
export type SessionEntry = { item: Item; direction: PromptDirection };
export type Answer = { typed: string; hinted: boolean; intervals: number[] };
export type StudyPreferences = {
  read(): Promise<SessionOptions>;
  write(options: SessionOptions): Promise<void>;
};

export const defaultSessionOptions: SessionOptions = {
  mode: "flashcards",
  direction: "forward",
  vocabulary: "all",
  size: 25,
};

export function initialWords(queue: StudyQueue, options: SessionOptions) {
  const eligible = studyItems(queue, options.vocabulary);
  return options.size === "All" ? eligible : eligible.slice(0, options.size);
}

function normalizeAnswer(value: string) {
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

export function matchingAnswer(value: string, accepted: readonly string[]): string | undefined {
  const normalized = normalizeAnswer(value);
  if (normalized) return accepted.find((answer) => normalizeAnswer(answer) === normalized);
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
  direction: SessionOptions["direction"],
  random = Math.random,
): SessionEntry[] {
  const entries = items.map<SessionEntry>((item) => ({
    item,
    direction: direction === "mixed" ? (random() < 0.5 ? "forward" : "reverse") : direction,
  }));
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

// Keep the original order and direction. Repeats must still belong to this
// session; Sync may have changed a card or recorded a newer answer elsewhere.
export function nextEntry(
  session: { id: string; entries: readonly SessionEntry[] },
  queue: StudyQueue,
  practiced: ReadonlySet<string>,
): SessionEntry | undefined {
  const eligible = new Map(queue.all.map((item) => [item.card.id, item]));
  let repeat: SessionEntry | undefined;
  for (const { item, direction } of session.entries) {
    const live = eligible.get(item.card.id);
    if (!live) continue;
    if (!practiced.has(item.card.id)) {
      if (sameItem(item, live)) return { item: live, direction };
    } else if (!repeat && live.reviews.at(-1)?.sessionId === session.id) {
      repeat = { item: live, direction };
    }
  }
  return repeat;
}
