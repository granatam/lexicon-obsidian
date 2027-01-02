import {
  Problem,
  cardNote,
  check,
  deletedWordsFolder,
  editCard,
  editDeckLimits,
  editProfilePreferences,
  eventNote,
  languageCode,
  markdown,
  note,
  noteByteLimit,
  profile,
  profileNote,
  readMeanings,
  renameTopic,
  review,
  scheduleId,
  profilePath,
  text,
  topicNameKey,
  undoNote,
  undoFolder,
  uuid,
  type Card,
  type CardContent,
  type Deck,
  type DeckLimits,
  type Profile,
  type Review,
  type ReviewPresentation,
  type StudyDefaults,
} from "./codec";
import { appendCard, byteLength, writeCardPack, type CardPack } from "./card-packs";
import {
  meaningLimit,
  normalizeVocabulary,
  sameMeaning,
  uniqueTranslations,
  type Meaning,
  type Suggestion,
} from "./meanings";
import { apply, engine, ratings, type Grade } from "./scheduler";
import { catalogByCode } from "./languages";
import {
  cleanCard,
  completeCard,
  ImportIndex,
  importLimit,
  type ConfirmedCard,
  type ImportResult,
} from "./import";

import {
  load,
  sameItem,
  languageDeletion,
  activeCards,
  isBuiltInLanguage,
  type Store,
  type Item,
  type Library,
  type LanguageDeletion,
  type StudyScope,
  type StudyMode,
  StudyQueues,
  studyItems,
} from "./library";
const undoPath = (eventId: string) => `${undoFolder}${uuid(eventId)}.md`;

function checkTopicName(lib: Library, name: string, except?: string) {
  const key = topicNameKey(name);
  if (lib.decks.some((d) => d.id !== except && topicNameKey(d.name) === key))
    throw new Problem("duplicate");
}

function checkDestination(lib: Library, deck: string, language?: string) {
  const topic = lib.study.get(deck);
  if (!topic || (language !== undefined && (topic.deck.language ?? "") !== language))
    throw new Problem("changed");
  return topic;
}

type Note = { id: string; path: string; raw: string };
function checkUnchanged(expected: readonly Note[], current: readonly Note[]) {
  const before = new Map(expected.map(({ id, raw }) => [id, raw]));
  if (current.length !== before.size || current.some(({ id, raw }) => before.get(id) !== raw))
    throw new Problem("changed");
}

export class LibraryService {
  private writingHistory = false;
  private exclusive?: "delete" | "batch";
  private libraryWrites = 0;
  private addingLanguages = new Set<string>();
  constructor(
    private store: Store,
    readonly now: () => number,
    readonly id: () => string,
  ) {}
  scan() {
    return load(this.store, this.now());
  }
  private async library() {
    const lib = await this.scan();
    check(lib);
    return lib;
  }
  async init(zone: string) {
    if (!this.store.empty()) throw new Problem("changed");
    await this.store.create(profilePath, profileNote(this.id(), zone));
  }
  private async writeLibrary<T>(write: () => Promise<T>) {
    if (this.exclusive) throw new Problem("busy");
    this.libraryWrites++;
    try {
      return await write();
    } finally {
      this.libraryWrites--;
    }
  }
  // Deletion also excludes ratings. Batches only exclude other library writes.
  private async exclusiveWrite<T>(kind: "batch" | "delete", write: (lib: Library) => Promise<T>) {
    if (this.exclusive || this.libraryWrites || (kind === "delete" && this.writingHistory))
      throw new Problem("busy");
    this.exclusive = kind;
    try {
      return await write(await this.library());
    } finally {
      this.exclusive = undefined;
    }
  }
  setStudyDefaults(old: Profile, limits: StudyDefaults) {
    return this.writeLibrary(() =>
      this.store.replace(profilePath, old.raw, editProfilePreferences(old.raw, { limits })),
    );
  }
  deck(name: string, language?: string) {
    return this.writeLibrary(async () => this.createDeck(await this.library(), name, language));
  }
  private async createDeck(lib: Library, name: string, language?: string) {
    name = text(name.trim(), 160);
    check(language === undefined || languageCode(language) === language);
    checkTopicName(lib, name);
    const id = uuid(this.id());
    const path = `Flashcards/Decks/${id}.md`;
    const raw = markdown({ pf_type: "deck", id, name, front_language: language, archived: false });
    await this.store.create(path, raw).catch(async (error) => {
      if ((await this.store.read(path).catch(() => undefined)) !== raw) throw error;
    });
    return id;
  }
  addLanguage(code: string) {
    return this.writeLibrary(async () => {
      const entry = catalogByCode.get(code);
      check(entry?.autonym);
      if (this.addingLanguages.has(code)) throw new Problem("busy");
      this.addingLanguages.add(code);
      try {
        const lib = await this.library();
        if (lib.languageCodes.has(code)) throw new Problem("duplicate");
        if (isBuiltInLanguage(code)) {
          const hiddenLanguages = [...lib.profile.hiddenLanguages].filter(
            (value) => value !== code,
          );
          await this.store.replace(
            profilePath,
            lib.profile.raw,
            editProfilePreferences(lib.profile.raw, { hiddenLanguages }),
          );
          return;
        }
        const id = uuid(this.id());
        await this.store.create(
          `Flashcards/Languages/${id}.md`,
          markdown({ pf_type: "language", id, code, name: entry.name }),
        );
      } finally {
        this.addingLanguages.delete(code);
      }
    });
  }
  deleteLanguage(plan: LanguageDeletion) {
    return this.exclusiveWrite("delete", async (lib) => {
      if (lib.languageConflicts.has(plan.code)) throw new Problem("duplicate");
      const current = languageDeletion(lib, plan.code);
      if (!current) throw new Problem("changed");
      const files = (plan: LanguageDeletion) => [
        ...plan.words,
        ...plan.topics,
        ...(plan.note ? [plan.note] : []),
      ];
      checkUnchanged(files(plan), files(current));

      await this.recordDeletedWords(current.words, plan.code);
      // Remove words before their topics so a failed trash operation leaves the rest reachable.
      await this.removeCards(lib, current.words, current.topics);
      const { topics, note } = current;
      for (const { path, raw } of note ? [...topics, note] : topics)
        await this.store.trash(path, raw);
      if (isBuiltInLanguage(plan.code) && !lib.profile.hiddenLanguages.has(plan.code)) {
        const raw = await this.store.read(profilePath);
        const latest = profile(raw);
        if (latest.id !== lib.profile.id) throw new Problem("changed");
        const hiddenLanguages = [...new Set([...latest.hiddenLanguages, plan.code])];
        await this.store.replace(
          profilePath,
          raw,
          editProfilePreferences(raw, { hiddenLanguages }),
        );
      }
    });
  }
  private async recordDeletedWords(cards: readonly Card[], language: string) {
    for (let offset = 0; offset < cards.length; offset += 1000) {
      const words = cards.slice(offset, offset + 1000).map(({ id }) => id);
      await this.store.create(
        `${deletedWordsFolder}${uuid(this.id())}.md`,
        markdown({ pf_type: "deleted_words", language, words }),
      );
    }
  }
  deleteVocabulary(expected: Card | Deck, words: readonly Card[]) {
    return this.exclusiveWrite("delete", async (lib) => {
      const deck = lib.allDecks.find(
        (d) => d.id === (expected.type === "deck" ? expected.id : expected.deck),
      );
      const current = lib.cards.filter((card) =>
        expected.type === "deck" ? card.deck === expected.id : card.id === expected.id,
      );
      if (!deck || (expected.type === "deck" && deck.raw !== expected.raw))
        throw new Problem("changed");
      checkUnchanged(words, current);
      await this.recordDeletedWords(current, deck.language ?? "");
      await this.removeCards(lib, current, expected.type === "deck" ? [deck] : []);
      if (expected.type === "deck") await this.store.trash(deck.path, deck.raw);
    });
  }
  private async removeCards(lib: Library, cards: readonly Card[], decks: readonly Deck[]) {
    const ids = new Set(cards.map(({ id }) => id));
    const topics = new Set(decks.map(({ id }) => id));
    for (const card of cards) {
      if (!lib.cardPacks.has(card.path)) await this.store.trash(card.path, card.raw);
    }
    for (const pack of lib.cardPacks.values()) {
      if (topics.has(pack.deck)) {
        await this.store.trash(pack.path, pack.raw);
      } else {
        const remaining = pack.cards.filter(({ id }) => !ids.has(id));
        if (remaining.length !== pack.cards.length)
          await this.savePack(lib.cardPacks, writeCardPack(pack.path, pack.deck, remaining));
      }
    }
  }
  renameTopic(deck: Deck, name: string) {
    return this.writeLibrary(async () => {
      checkTopicName(await this.library(), name, deck.id);
      await this.store.replace(deck.path, deck.raw, renameTopic(deck, name));
    });
  }
  setDeckLimits(deck: Deck, limits: DeckLimits) {
    return this.writeLibrary(() =>
      this.store.replace(deck.path, deck.raw, editDeckLimits(deck.raw, limits)),
    );
  }
  card(deck: string, content: CardContent, old?: Card, language?: string) {
    return this.writeLibrary(async () => {
      const lib = await this.library();
      const topic = checkDestination(lib, deck, language);
      if (!old) return this.createCard(lib, deck, content);
      const live = topic.items.find(({ card }) => card.id === old.id)?.card;
      if (!live || live.raw !== old.raw) throw new Problem("changed");
      await this.updateCard(lib, live, content);
    });
  }
  private async updateCard(lib: Library, card: Card, content: CardContent) {
    const raw = editCard(card.raw, content);
    check(byteLength(raw) <= noteByteLimit);
    const pack = lib.cardPacks.get(card.path);
    if (!pack) return this.store.replace(card.path, card.raw, raw);
    const next = pack.cards.map((entry) => (entry.id === card.id ? { ...card, raw } : entry));
    await this.savePack(lib.cardPacks, writeCardPack(pack.path, pack.deck, next));
  }
  private createCard(lib: Library, deck: string, content: CardContent) {
    const id = this.id();
    const raw = cardNote(id, deck, this.now(), content);
    check(byteLength(raw) <= noteByteLimit);
    const path = `Flashcards/Cards/${deck}/${id}.md`;
    const card = note(path, raw);
    check(card.type === "card");
    const pack = appendCard(lib.cardPacks, card, lib.cards);
    return this.savePack(lib.cardPacks, pack);
  }
  private async savePack(packs: Map<string, CardPack>, next: CardPack) {
    const { path, raw } = next;
    const previous = packs.get(path);
    try {
      if (previous) await this.store.replace(path, previous.raw, raw);
      else await this.store.create(path, raw);
    } catch (error) {
      // The vault can report an error after applying the write.
      if ((await this.store.read(path).catch(() => undefined)) !== raw) throw error;
    }
    packs.set(path, next);
  }
  async importCards(language: string, confirmed: readonly ConfirmedCard[]) {
    check(language && confirmed.length > 0 && confirmed.length <= importLimit);
    return this.exclusiveWrite("batch", async (lib) => {
      for (const id of new Set(confirmed.map(({ topicId }) => topicId)))
        if (id !== undefined) checkDestination(lib, id, language);
      const topicsByName = new Map<string, string | Promise<string>>(
        lib.decks
          .filter((deck) => deck.language === language)
          .map((deck) => [topicNameKey(deck.name), deck.id]),
      );
      const seen = new ImportIndex(activeCards(lib, language));
      const result: ImportResult = { added: 0, addedTopics: [], skipped: 0, failures: [] };
      const addedTopics = new Set<string>();
      for (const [index, input] of confirmed.entries()) {
        let message = "Check the word, translations, examples and hint.";
        try {
          check(completeCard(input));
          const card = cleanCard(input);
          const front = text(card.word, 300);
          const meanings = readMeanings(
            card.meanings.map((meaning) => ({ ...meaning, id: this.id() })),
          );
          const details = card.hint
            ? { hint: text(card.hint), example: "", exampleTranslation: "" }
            : undefined;
          const match = seen.match(card);
          if (match === "exact") {
            result.skipped++;
            continue;
          }
          if (match && input.reviewedOverlap !== true) {
            result.failures.push({
              index,
              message: "Review the possible duplicate before importing.",
            });
            continue;
          }
          let topicId = input.topicId;
          if (input.newTopic !== undefined) {
            message = "Could not create the suggested topic. Choose another topic or try again.";
            const key = topicNameKey(input.newTopic);
            let destination = topicsByName.get(key);
            if (!destination) {
              destination = this.createDeck(lib, input.newTopic, language);
              topicsByName.set(key, destination);
            }
            topicId = await destination;
          }
          check(topicId);
          message = "Could not create the card. Check vault access and try again.";
          await this.createCard(lib, topicId, { front, meanings, details });
          addedTopics.add(topicId);
          seen.add(card);
          result.added++;
        } catch {
          result.failures.push({ index, message });
        }
      }
      result.addedTopics = [...addedTopics];
      return result;
    });
  }
  saveGenerated(deck: string, language: string, suggestions: readonly Suggestion[]) {
    return this.exclusiveWrite("batch", async (lib) => {
      checkDestination(lib, deck, language);
      const cards = new Map<string, Card[]>();
      for (const card of activeCards(lib, language)) {
        const key = normalizeVocabulary(card.front);
        const list = cards.get(key) ?? [];
        list.push(card);
        cards.set(key, list);
      }
      const grouped = new Map<string, { word: string; meanings: Meaning[]; card?: Card }>();
      let duplicates = 0;
      for (const { word, ...content } of suggestions) {
        text(word, 300);
        content.translations = uniqueTranslations(content.translations);
        const [meaning] = readMeanings([{ ...content, id: this.id() }]);
        const key = normalizeVocabulary(word);
        const existing = cards.get(key) ?? [];
        let group = grouped.get(key);
        if (!group) {
          group = {
            word,
            meanings: [],
            card: existing.find((card) => card.deck === deck),
          };
          grouped.set(key, group);
        }
        if (
          group.meanings.some((entry) => sameMeaning(entry, meaning)) ||
          existing.some((card) => card.meanings.some((entry) => sameMeaning(entry, meaning)))
        ) {
          duplicates++;
          continue;
        }
        group.meanings.push(meaning);
        check(group.meanings.length + (group.card?.meanings.length ?? 0) <= meaningLimit);
      }
      let added = 0;
      let updated = 0;
      for (const { word, meanings, card } of grouped.values()) {
        if (!meanings.length) continue;
        try {
          if (card) {
            await this.updateCard(lib, card, {
              front: card.front,
              back: card.back,
              meanings: [...card.meanings, ...meanings],
            });
            updated++;
          } else {
            await this.createCard(lib, deck, { front: word, meanings });
            added++;
          }
        } catch {
          return { added, updated, duplicates, incomplete: true };
        }
      }
      return { added, updated, duplicates, incomplete: false };
    });
  }
  async preview(item: Item) {
    const fsrs = await engine,
      at = this.now();
    const id = scheduleId(item.card.id);
    return ratings.map((r) => +apply(fsrs, id, item.state, r, at).dueAt - at);
  }
  prepare(
    lib: Library,
    item: Item,
    rating: Grade,
    session: string,
    presentation?: ReviewPresentation,
  ) {
    return review(
      lib.profile,
      this.id(),
      item.card.id,
      new Date(this.now()).toISOString(),
      rating,
      item.reviews.at(-1)?.id ?? null,
      session,
      presentation,
    );
  }
  private async writeHistory(write: () => Promise<void>) {
    if (this.writingHistory || this.exclusive === "delete") throw new Problem("busy");
    this.writingHistory = true;
    try {
      await write();
    } finally {
      this.writingHistory = false;
    }
  }
  private async verify(path: string, raw: string) {
    if ((await this.store.read(path)) !== raw) throw new Problem("duplicate", path);
  }
  private async appendHistory(path: string, raw: string) {
    try {
      await this.store.create(path, raw);
    } catch {
      // Sync or the host can report an error after the immutable file was created.
      return this.verify(path, raw);
    }
    return this.verify(path, raw);
  }
  commit(
    item: Item,
    event: Review,
    scope: StudyScope = { deckId: item.card.deck },
    mode: StudyMode = "all",
  ) {
    return this.writeHistory(async () => {
      const path = `Flashcards/Reviews/${event.ratedAt.slice(0, 4)}/${event.ratedAt.slice(5, 7)}/${uuid(event.id)}.md`;
      const raw = eventNote(event);
      const paths = this.store.paths();
      if (paths.includes(undoPath(event.id))) throw new Problem("changed");
      if (paths.includes(path)) return this.verify(path, raw);
      const at = Date.parse(event.ratedAt);
      const lib = await load(this.store, at);
      if (
        !lib ||
        event.profileFingerprint !== lib.profile.fingerprint ||
        event.directionId !== scheduleId(item.card.id) ||
        !studyItems(new StudyQueues(lib, at).get(scope), mode).some((i) => sameItem(item, i))
      )
        throw new Problem("changed");
      apply(await engine, event.directionId, item.state, event.rating, at);
      return this.appendHistory(path, raw);
    });
  }
  undo(item: Item, event: Review, scope: StudyScope) {
    return this.writeHistory(async () => {
      const lib = await this.scan();
      if (!lib || event.profileFingerprint !== lib.profile.fingerprint)
        throw new Problem("changed");
      const path = undoPath(event.id);
      const raw = undoNote(lib.profile, event.id);
      if (this.store.paths().includes(path)) return this.verify(path, raw);
      const topic = lib.study.get(item.card.deck);
      const deck = topic?.deck;
      const live = topic?.items.find(({ card }) => card.id === item.card.id);
      const last = live?.reviews.at(-1);
      if (
        !deck ||
        ("deckId" in scope ? deck.id !== scope.deckId : (deck.language ?? "") !== scope.language) ||
        !live ||
        !last ||
        eventNote(last) !== eventNote(event) ||
        !sameItem(item, { ...live, reviews: live.reviews.slice(0, -1) })
      )
        throw new Problem("changed");
      return this.appendHistory(path, raw);
    });
  }
}
