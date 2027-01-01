import {
  Problem,
  check,
  deletedWordsFolder,
  eventNote,
  note,
  noteByteLimit,
  profile,
  readDeletedWords,
  readEvent,
  readUndo,
  profilePath,
  scheduledCardId,
  undoFolder,
  type Card,
  type Deck,
  type Language,
  type Profile,
  type Review,
} from "./codec";
import { byteLength, fileByteLimit, isCardPack, readCardPack, type CardPack } from "./card-packs";
import { apply, engine, type State } from "./scheduler";
import { localDay, type ActivityReview } from "./activity";
export interface Store {
  paths(): string[];
  empty(): boolean;
  read(path: string): Promise<string>;
  create(path: string, raw: string): Promise<void>;
  replace(path: string, expected: string, next: string): Promise<void>;
  trash(path: string, expected: string): Promise<void>;
}
const builtInLanguageCodes = ["en", "es"];
export const isBuiltInLanguage = (code: string) => builtInLanguageCodes.includes(code);
export type Item = { card: Card; state?: State; reviews: readonly Review[] };
type DeckStudy = {
  deck: Deck;
  items: Item[];
  cardCount: number;
  newToday: number;
  reviewedToday: number;
};
export type Library = {
  profile: Profile;
  day: string;
  decks: Deck[];
  allDecks: readonly Deck[];
  cards: readonly Card[];
  cardPacks: Map<string, CardPack>;
  languages: Map<string, Language>;
  languageConflicts: ReadonlySet<string>;
  languageCodes: ReadonlySet<string>;
  items: Item[];
  warnings: number;
  study: Map<string, DeckStudy>;
  activity: readonly ActivityReview[];
};

// Include active words even if a clock-skew warning kept them out of the scheduler.
export function activeCards(lib: Library, language: string) {
  return lib.cards.filter((card) => {
    const topic = lib.study.get(card.deck);
    return !card.archived && topic && (topic.deck.language ?? "") === language;
  });
}

export type StudyScope = { deckId: string } | { language: string };
export type StudyMode = "all" | "scheduled" | "new";
export type StudyQueue = { due: Item[]; fresh: Item[]; all: Item[] };

function emptyQueue(): StudyQueue {
  return { due: [], fresh: [], all: [] };
}

// Walk the library's review-first ordering once. A word consumes its topic's
// allowance exactly once and appears in both queues in the same relative order.
export class StudyQueues {
  private topics = new Map<string, StudyQueue>();
  private languages = new Map<string, StudyQueue>();

  constructor(lib: Library, at: number) {
    for (const item of lib.items) {
      if (item.state && +item.state.dueAt > at) continue;
      const study = lib.study.get(item.card.deck);
      if (!study) continue;
      const { deck, reviewedToday, newToday } = study;
      const topic = this.topics.get(deck.id) ?? emptyQueue();
      const key = item.state ? "reviewPerDay" : "newPerDay";
      const override = deck.limits[key];
      const limit =
        override === "unlimited" ? Infinity : (override ?? lib.profile[key] ?? Infinity);
      const used = item.state ? reviewedToday - newToday : newToday;
      const group = item.state ? "due" : "fresh";
      if (topic[group].length >= limit - used) continue;
      const code = deck.language ?? "";
      const language = this.languages.get(code) ?? emptyQueue();
      topic[group].push(item);
      topic.all.push(item);
      language[group].push(item);
      language.all.push(item);
      this.topics.set(deck.id, topic);
      this.languages.set(code, language);
    }
  }

  get(scope: StudyScope) {
    return (
      ("deckId" in scope ? this.topics.get(scope.deckId) : this.languages.get(scope.language)) ??
      emptyQueue()
    );
  }
}
export function studyItems(summary: StudyQueue, mode: StudyMode) {
  return mode === "scheduled" ? summary.due : mode === "new" ? summary.fresh : summary.all;
}

export function studyProgress(lib: Library, scope: StudyScope) {
  let introduced = 0;
  let total = 0;
  for (const { deck, cardCount, items } of lib.study.values()) {
    if ("deckId" in scope ? deck.id !== scope.deckId : (deck.language ?? "") !== scope.language) {
      continue;
    }
    // The full vocabulary includes words held out of scheduling by clock-skew warnings.
    total += cardCount;
    for (const { state } of items) {
      if (state) introduced++;
    }
  }
  return { introduced, total, fraction: total ? introduced / total : 0 };
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function studyOrder(a: Item, b: Item) {
  if (!!a.state !== !!b.state) return a.state ? -1 : 1;
  const order =
    a.state && b.state ? +a.state.dueAt - +b.state.dueAt : cmp(a.card.created, b.card.created);
  return order || cmp(a.card.id, b.card.id);
}
export async function load(store: Store, at: number): Promise<Library | null> {
  const paths = store.paths();
  if (!paths.includes(profilePath)) {
    if (!store.empty()) throw new Problem("missing", profilePath);
    return null;
  }
  let p: Profile;
  try {
    p = profile(await store.read(profilePath));
  } catch {
    throw new Problem("invalid", profilePath);
  }
  const allDecks: Deck[] = [],
    languages = new Map<string, Language>(),
    languageConflicts = new Set<string>(),
    cardPacks = new Map<string, CardPack>(),
    cards: Card[] = [],
    events = new Map<string, Review>(),
    deletedWords = new Map<string, string>(),
    undone = new Set<string>(),
    ids = new Set<string>();
  let warnings = 0;
  for (const path of paths) {
    if (path === profilePath) continue;
    try {
      const raw = await store.read(path);
      const size = byteLength(raw);
      check(size <= fileByteLimit(path));
      if (isCardPack(path) && !raw.startsWith("---")) {
        const pack = readCardPack(path, raw);
        for (const card of pack.cards) {
          if (ids.has(card.id)) throw new Problem("duplicate", path);
          ids.add(card.id);
          cards.push(card);
        }
        cardPacks.set(path, pack);
      } else if (path.startsWith(deletedWordsFolder)) {
        const { language, words } = readDeletedWords(raw);
        for (const id of words) deletedWords.set(id, language);
      } else if (path.startsWith(undoFolder)) {
        undone.add(readUndo(raw, p));
      } else if (path.startsWith("Flashcards/Reviews/")) {
        const event = readEvent(raw, p);
        const old = events.get(event.id);
        if (old) {
          if (eventNote(old) !== eventNote(event)) throw new Problem("duplicate", path);
          warnings++;
        }
        events.set(event.id, event);
      } else {
        check(size <= noteByteLimit);
        const n = note(path, raw);
        if (n.type === "language") {
          if (languages.has(n.code) || languageConflicts.has(n.code)) {
            languages.delete(n.code);
            languageConflicts.add(n.code);
            warnings++;
          } else languages.set(n.code, n);
        } else {
          if (ids.has(n.id)) throw new Problem("duplicate", path);
          ids.add(n.id);
          if (n.type === "card") cards.push(n);
          else allDecks.push(n);
        }
      }
    } catch (e) {
      if (e instanceof Problem && e.path) throw e;
      throw new Problem("invalid", path);
    }
  }
  const decks = allDecks.filter((deck) => !deck.archived);
  const deckLanguages = new Map(allDecks.map((deck) => [deck.id, deck.language ?? ""]));
  const languageCodes = new Set([
    ...builtInLanguageCodes.filter((code) => !p.hiddenLanguages.has(code)),
    ...languages.keys(),
    ...languageConflicts,
  ]);
  for (const deck of allDecks) {
    if (deck.language || !deck.archived) languageCodes.add(deck.language ?? "");
  }
  const fsrs = await engine;
  const groups = new Map<string, Review[]>();
  for (const event of events.values()) {
    if (undone.has(event.id)) continue;
    const key = scheduledCardId(event.directionId);
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  const today = localDay(p.day, at);
  const study = new Map<string, DeckStudy>(
    decks.map((deck) => [
      deck.id,
      { deck, items: [], cardCount: 0, newToday: 0, reviewedToday: 0 },
    ]),
  );
  const byId = new Map(cards.map((c) => [c.id, c]));
  const activity: ActivityReview[] = [];
  const items: Item[] = [];
  for (const [id, group] of groups) {
    group.sort((a, b) => Date.parse(a.ratedAt) - Date.parse(b.ratedAt) || cmp(a.id, b.id));
    const card = byId.get(id);
    const skewed = Date.parse(group[group.length - 1].ratedAt) > at + 300000;
    const bucket = card && study.get(card.deck);
    const language = (card ? deckLanguages.get(card.deck) : deletedWords.get(id)) ?? "";
    if (!language) languageCodes.add("");
    for (const [index, event] of group.entries()) {
      const ratedAt = Date.parse(event.ratedAt);
      const date = localDay(p.day, ratedAt);
      activity.push({ cardId: id, ratedAt, date, language });
      if (!skewed && date === today && bucket) {
        bucket.reviewedToday++;
        if (index === 0) bucket.newToday++;
      }
    }
    if (skewed) {
      warnings++;
      continue;
    }
    if (!card || card.archived) {
      if (card || !deletedWords.has(id)) warnings++;
      continue;
    }
    let state: State | undefined;
    for (const [index, e] of group.entries()) {
      if (e.previousEventId !== (group[index - 1]?.id ?? null)) warnings++;
      state = apply(fsrs, e.directionId, state, e.rating, Date.parse(e.ratedAt));
    }
    if (bucket) items.push({ card, state, reviews: group });
  }
  for (const card of cards) {
    if (card.archived) continue;
    const bucket = study.get(card.deck);
    if (!bucket) {
      warnings++;
      continue;
    }
    bucket.cardCount++;
    if (!groups.has(card.id)) items.push({ card, reviews: [] });
  }
  items.sort(studyOrder);
  for (const item of items) study.get(item.card.deck)?.items.push(item);
  decks.sort((a, b) => a.name.localeCompare(b.name));
  return {
    profile: p,
    decks,
    allDecks,
    cards,
    cardPacks,
    languages,
    languageConflicts,
    languageCodes,
    items,
    warnings,
    day: today,
    study,
    activity,
  };
}
export function languageDeletion(lib: Library, code: string) {
  if (!code || lib.languageConflicts.has(code)) return;
  const topics = lib.allDecks.filter((deck) => deck.language === code);
  const note = lib.languages.get(code);
  if (
    !topics.length &&
    !note &&
    !(isBuiltInLanguage(code) && !lib.profile.hiddenLanguages.has(code))
  )
    return;

  const ids = new Set(topics.map((deck) => deck.id));
  const words = lib.cards.filter((card) => ids.has(card.deck));
  return { code, topics, words, note };
}
export type LanguageDeletion = NonNullable<ReturnType<typeof languageDeletion>>;

// Compare the source note and effective history. The schedule is derived
// from them, and a file rename alone does not invalidate a study prompt.
export function sameItem(a: Item, b: Item | undefined) {
  return (
    b?.card.raw === a.card.raw &&
    a.reviews.length === b.reviews.length &&
    JSON.stringify(a.reviews) === JSON.stringify(b.reviews)
  );
}
