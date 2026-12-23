import {
  Problem,
  cardDetailFields,
  check,
  edit,
  editDeckLanguage,
  editDeckLimits,
  editProfilePreferences,
  eventNote,
  languageCode,
  markdown,
  note,
  profile,
  profileNote,
  readDeletedWords,
  readEvent,
  readMeanings,
  readUndo,
  renameNote,
  review,
  text,
  undoNote,
  uuid,
  type Card,
  type CardDetails,
  type Deck,
  type DeckLimits,
  type Language,
  type Profile,
  type Review,
  type ReviewPresentation,
} from "./codec";
import {
  meaningLimit,
  normalizeVocabulary,
  sameMeaning,
  type Meaning,
  type Suggestion,
} from "./meanings";
import { apply, engine, ratings, type Grade, type State } from "./scheduler";
import { localDay, type LanguageActivityReview } from "./activity";
import { catalogByCode } from "./languages";
import {
  cleanCard,
  completeCard,
  ImportIndex,
  type ConfirmedCard,
  type ImportResult,
} from "./import";

export interface Store {
  paths(): string[];
  empty(): boolean;
  read(path: string): Promise<string>;
  create(path: string, raw: string): Promise<void>;
  replace(path: string, expected: string, next: string): Promise<void>;
  trash(path: string, expected: string): Promise<void>;
}
const settings = "Flashcards/Profile.md";
const undoFolder = "Flashcards/Reviews/Undo/";
const deletedWordsFolder = "Flashcards/DeletedWords/";
const undoPath = (eventId: string) => `${undoFolder}${uuid(eventId)}.md`;
export const builtInLanguageCodes = ["en", "es"] as const;
function isBuiltInLanguage(code: string) {
  return builtInLanguageCodes.some((builtIn) => builtIn === code);
}
export type Item = { card: Card; state?: State; reviews: readonly Review[]; lastId?: string };
type DeckStudy = {
  deck: Deck;
  items: Item[];
  cardCount: number;
  newToday: number;
  reviewedToday: number;
};
type RatedActivity = LanguageActivityReview & { readonly rating: Grade; readonly first: boolean };
export type Library = {
  profile: Profile;
  decks: Deck[];
  allDecks: readonly Deck[];
  cards: readonly Card[];
  languages: Map<string, Language>;
  languageConflicts: ReadonlySet<string>;
  deckLanguageCodes: ReadonlySet<string>;
  items: Item[];
  warnings: number;
  reviewedToday: number;
  study: Map<string, DeckStudy>;
  activity: readonly RatedActivity[];
};
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export function queue(lib: Library, at: number, deckId: string) {
  const study = lib.study.get(deckId);
  const pool = study?.items ?? [];
  const newToday = study?.newToday ?? 0;
  const reviewedToday = study?.reviewedToday ?? 0;
  const limits = study?.deck.limits;
  const newRemaining = Math.max(0, (limits?.newPerDay ?? lib.profile.newPerDay) - newToday);
  const reviewRemaining = Math.max(
    0,
    (limits?.reviewPerDay ?? lib.profile.reviewPerDay ?? Infinity) - (reviewedToday - newToday),
  );
  const dueNow = pool.filter((i) => i.state && +i.state.dueAt <= at);
  const due = dueNow.slice(0, reviewRemaining);
  const fresh = pool.filter((i) => !i.state).slice(0, newRemaining);
  return { due, fresh, all: [...due, ...fresh], dueNow: dueNow.length, reviewedToday };
}
export type StudyScope = { deckId: string } | { language: string };
export const studyModes = ["all", "scheduled", "new"] as const;
export type StudyMode = (typeof studyModes)[number];

export function scopedQueue(lib: Library, at: number, scope: StudyScope) {
  if ("deckId" in scope) return queue(lib, at, scope.deckId);
  const eligible = new Set<string>();
  let dueNow = 0;
  let reviewedToday = 0;
  for (const deck of lib.decks) {
    if ((deck.language ?? "") !== scope.language) continue;
    const topic = queue(lib, at, deck.id);
    for (const { card } of topic.all) eligible.add(card.id);
    dueNow += topic.dueNow;
    reviewedToday += topic.reviewedToday;
  }
  // The library has one item per word UUID. Its ordering breaks ties across topics.
  const all = lib.items.filter(({ card }) => eligible.has(card.id));
  return {
    all,
    due: all.filter((item) => item.state),
    fresh: all.filter((item) => !item.state),
    dueNow,
    reviewedToday,
  };
}
export function studyItems(summary: ReturnType<typeof queue>, mode: StudyMode) {
  return mode === "scheduled" ? summary.due : mode === "new" ? summary.fresh : summary.all;
}
export async function load(store: Store, at: number): Promise<Library | null> {
  const paths = store.paths();
  if (!paths.includes(settings)) {
    if (!store.empty()) throw new Problem("missing", settings);
    return null;
  }
  let p: Profile;
  try {
    p = profile(await store.read(settings));
  } catch {
    throw new Problem("invalid", settings);
  }
  const allDecks: Deck[] = [],
    languages = new Map<string, Language>(),
    languageConflicts = new Set<string>(),
    deckLanguageCodes = new Set<string>(),
    deckLanguages = new Map<string, string>(),
    cards: Card[] = [],
    events = new Map<string, Review>(),
    deletedWords = new Map<string, string>(),
    undone = new Set<string>(),
    ids = new Set<string>();
  let warnings = 0;
  for (const path of paths) {
    if (path === settings) continue;
    try {
      const raw = await store.read(path);
      check(raw.length <= 262144);
      if (path.startsWith(deletedWordsFolder)) {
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
          else {
            if (n.language) deckLanguageCodes.add(n.language);
            deckLanguages.set(n.id, n.language ?? "");
            allDecks.push(n);
          }
        }
      }
    } catch (e) {
      if (e instanceof Problem && e.path) throw e;
      throw new Problem("invalid", path);
    }
  }
  const decks = allDecks.filter((deck) => !deck.archived);
  const fsrs = await engine;
  const groups = new Map<string, Review[]>();
  for (const event of events.values()) {
    if (undone.has(event.id)) continue;
    const key = event.directionId.slice(0, -2);
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  const today = localDay(p.day, at);
  let reviewedToday = 0;
  const study = new Map<string, DeckStudy>(
    decks.map((deck) => [
      deck.id,
      { deck, items: [], cardCount: 0, newToday: 0, reviewedToday: 0 },
    ]),
  );
  const byId = new Map(cards.map((c) => [c.id, c]));
  const activity: RatedActivity[] = [];
  const items: Item[] = [];
  for (const [id, group] of groups) {
    group.sort((a, b) => Date.parse(a.ratedAt) - Date.parse(b.ratedAt) || cmp(a.id, b.id));
    const card = byId.get(id);
    const skewed = Date.parse(group[group.length - 1].ratedAt) > at + 300000;
    const bucket = card && study.get(card.deck);
    for (const [index, event] of group.entries()) {
      const ratedAt = Date.parse(event.ratedAt);
      const date = localDay(p.day, ratedAt);
      activity.push({
        cardId: id,
        ratedAt,
        date,
        deckId: card?.deck,
        language: card ? (deckLanguages.get(card.deck) ?? "") : (deletedWords.get(id) ?? ""),
        rating: event.rating,
        first: index === 0,
      });
      if (skewed || date !== today) continue;
      reviewedToday++;
      if (bucket) {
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
    if (bucket) items.push({ card, state, reviews: group, lastId: group.at(-1)?.id });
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
  items.sort(
    (a, b) =>
      (a.state && b.state
        ? +a.state.dueAt - +b.state.dueAt
        : a.state
          ? -1
          : b.state
            ? 1
            : cmp(a.card.created, b.card.created)) || cmp(a.card.id, b.card.id),
  );
  for (const item of items) study.get(item.card.deck)?.items.push(item);
  decks.sort((a, b) => a.name.localeCompare(b.name));
  return {
    profile: p,
    decks,
    allDecks,
    cards,
    languages,
    languageConflicts,
    deckLanguageCodes,
    items,
    warnings,
    reviewedToday,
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

export function same(a: Item, b: Item | undefined) {
  return (
    b?.card.raw === a.card.raw &&
    a.reviews.length === b.reviews.length &&
    JSON.stringify(a.reviews) === JSON.stringify(b.reviews)
  );
}
export class Service {
  private saving = false;
  private deleting = false;
  private libraryWrites = 0;
  private writingBatch = false;
  private addingLanguages = new Set<string>();
  constructor(
    private store: Store,
    readonly now: () => number,
    readonly id: () => string,
  ) {}
  scan() {
    return load(this.store, this.now());
  }
  async init(zone: string) {
    if (!this.store.empty()) throw new Problem("changed");
    await this.store.create(settings, profileNote(this.id(), zone));
  }
  private async writeLibrary<T>(write: () => Promise<T>) {
    if (this.deleting || this.writingBatch) throw new Problem("busy");
    this.libraryWrites++;
    try {
      return await write();
    } finally {
      this.libraryWrites--;
    }
  }
  async setStudyDefaults(old: Profile, limits: DeckLimits) {
    return this.writeLibrary(() =>
      this.store.replace(settings, old.raw, editProfilePreferences(old.raw, { limits })),
    );
  }
  async deck(name: string, language?: string) {
    return this.writeLibrary(() => this.createDeck(name, language));
  }
  private async createDeck(name: string, language?: string) {
    const lib = await this.scan();
    check(lib);
    name = text(name.trim(), 160);
    check(language === undefined || languageCode(language) === language);
    if (lib.decks.some((d) => d.name.normalize().toLowerCase() === name.normalize().toLowerCase()))
      throw new Problem("duplicate");
    const id = uuid(this.id());
    await this.store.create(
      `Flashcards/Decks/${id}.md`,
      markdown({ pf_type: "deck", id, name, front_language: language, archived: false }),
    );
    return id;
  }
  async addLanguage(code: string) {
    return this.writeLibrary(() => this.enableLanguage(code));
  }
  private async enableLanguage(code: string) {
    const entry = catalogByCode.get(code);
    check(entry);
    if (this.addingLanguages.has(code)) throw new Problem("busy");
    this.addingLanguages.add(code);
    try {
      const lib = await this.scan();
      check(lib);
      const hidden = lib.profile.hiddenLanguages.has(code);
      if (
        (isBuiltInLanguage(code) && !hidden) ||
        lib.deckLanguageCodes.has(code) ||
        lib.languages.has(code) ||
        lib.languageConflicts.has(code)
      )
        throw new Problem("duplicate");
      if (isBuiltInLanguage(code)) {
        const hiddenLanguages = [...lib.profile.hiddenLanguages].filter((value) => value !== code);
        await this.store.replace(
          settings,
          lib.profile.raw,
          editProfilePreferences(lib.profile.raw, { hiddenLanguages }),
        );
        return;
      }
      await this.createLanguageNote(code, entry.name);
    } finally {
      this.addingLanguages.delete(code);
    }
  }
  private createLanguageNote(code: string, name: string) {
    const id = uuid(this.id());
    return this.store.create(
      `Flashcards/Languages/${id}.md`,
      markdown({ pf_type: "language", id, code, name }),
    );
  }
  async deleteLanguage(plan: LanguageDeletion) {
    if (this.deleting || this.saving || this.libraryWrites) throw new Problem("busy");
    this.deleting = true;
    try {
      const lib = await this.scan();
      check(lib);
      if (lib.languageConflicts.has(plan.code)) throw new Problem("duplicate");
      const current = languageDeletion(lib, plan.code);
      if (!current) throw new Problem("changed");
      const files = (plan: LanguageDeletion) => [
        ...plan.words,
        ...plan.topics,
        ...(plan.note ? [plan.note] : []),
      ];
      const expected = new Map(files(plan).map(({ path, raw }) => [path, raw]));
      const pending = files(current);
      if (
        pending.length !== expected.size ||
        pending.some(({ path, raw }) => expected.get(path) !== raw)
      )
        throw new Problem("changed");

      await this.recordDeletedWords(current.words, plan.code);
      // Remove words before their topics so a failed trash operation leaves the rest reachable.
      for (const { path, raw } of pending) await this.store.trash(path, raw);
      if (isBuiltInLanguage(plan.code) && !lib.profile.hiddenLanguages.has(plan.code)) {
        const raw = await this.store.read(settings);
        const latest = profile(raw);
        if (latest.id !== lib.profile.id) throw new Problem("changed");
        const hiddenLanguages = [...new Set([...latest.hiddenLanguages, plan.code])];
        await this.store.replace(settings, raw, editProfilePreferences(raw, { hiddenLanguages }));
      }
    } finally {
      this.deleting = false;
    }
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
  async deleteVocabulary(expected: Card | Deck, words: readonly Card[]) {
    if (this.deleting || this.saving || this.libraryWrites) throw new Problem("busy");
    this.deleting = true;
    try {
      const lib = await this.scan();
      check(lib);
      const deck = lib.allDecks.find(
        (d) => d.id === (expected.type === "deck" ? expected.id : expected.deck),
      );
      const current = lib.cards.filter((card) =>
        expected.type === "deck" ? card.deck === expected.id : card.id === expected.id,
      );
      const before = new Map(words.map((card) => [card.path, card.raw]));
      if (
        !deck ||
        (expected.type === "deck" && deck.raw !== expected.raw) ||
        current.length !== before.size ||
        current.some((card) => before.get(card.path) !== card.raw)
      )
        throw new Problem("changed");
      await this.recordDeletedWords(current, deck.language ?? "");
      for (const card of current) await this.store.trash(card.path, card.raw);
      if (expected.type === "deck") await this.store.trash(deck.path, deck.raw);
    } finally {
      this.deleting = false;
    }
  }
  async renameTopic(deck: Deck, name: string) {
    return this.writeLibrary(async () => {
      const lib = await this.scan();
      check(lib);
      const key = name.trim().normalize().toLowerCase();
      if (lib.decks.some((d) => d.id !== deck.id && d.name.normalize().toLowerCase() === key))
        throw new Problem("duplicate");
      await this.store.replace(deck.path, deck.raw, renameNote(deck.raw, name, deck));
    });
  }
  async moveDeck(deck: Deck, language: string) {
    return this.writeLibrary(() =>
      this.store.replace(deck.path, deck.raw, editDeckLanguage(deck.raw, language)),
    );
  }
  async setDeckLimits(deck: Deck, limits: DeckLimits) {
    return this.writeLibrary(() =>
      this.store.replace(deck.path, deck.raw, editDeckLimits(deck.raw, limits)),
    );
  }
  async card(
    deck: string,
    front: string,
    back: string,
    old?: Card,
    workspaceCode?: string,
    details?: CardDetails,
    meanings?: Meaning[],
  ) {
    return this.writeLibrary(() =>
      this.saveCard(deck, front, back, old, workspaceCode, details, meanings),
    );
  }
  private async saveCard(
    deck: string,
    front: string,
    back: string,
    old?: Card,
    workspaceCode?: string,
    details?: CardDetails,
    meanings?: Meaning[],
  ) {
    const lib = await this.scan();
    check(lib);
    const destination = lib.decks.find((d) => d.id === deck);
    if (
      !destination ||
      (workspaceCode !== undefined && (destination.language ?? "") !== workspaceCode)
    )
      throw new Problem("changed");
    text(front);
    text(back);
    if (old) {
      if (
        !lib.items.some(
          (i) => i.card.id === old.id && i.card.path === old.path && i.card.deck === deck,
        )
      )
        throw new Problem("changed");
      await this.store.replace(old.path, old.raw, edit(old.raw, front, back, details, meanings));
    } else {
      const fields = details && cardDetailFields(details);
      for (const value of Object.values(fields ?? {})) {
        if (value !== undefined) text(value);
      }
      await this.createCard(deck, front, back, fields, meanings);
    }
  }
  private createCard(
    deck: string,
    front: string,
    back: string,
    fields?: ReturnType<typeof cardDetailFields>,
    meanings?: Meaning[],
  ) {
    const id = uuid(this.id());
    const raw = markdown({
      pf_type: "flashcard",
      id,
      deck_id: deck,
      kind: "basic",
      front,
      back,
      ...fields,
      pf_meanings: meanings && readMeanings(meanings),
      archived: false,
      created_at: new Date(this.now()).toISOString(),
    });
    check(new TextEncoder().encode(raw).length <= 262144);
    const path = `Flashcards/Cards/${uuid(deck)}/${id}.md`;
    return this.store.create(path, raw).catch(async (error) => {
      // The vault can report an error after creating the file.
      if ((await this.store.read(path).catch(() => undefined)) !== raw) throw error;
    });
  }
  private async writeBatch<T>(deck: string, language: string, write: (lib: Library) => Promise<T>) {
    if (this.deleting || this.writingBatch || this.libraryWrites) throw new Problem("busy");
    this.writingBatch = true;
    this.libraryWrites++;
    try {
      const lib = await this.scan();
      const topic = lib?.decks.find((candidate) => candidate.id === deck);
      if (!lib || !topic || (topic.language ?? "") !== language) throw new Problem("changed");
      return await write(lib);
    } finally {
      this.libraryWrites--;
      this.writingBatch = false;
    }
  }
  async importCards(deck: string, language: string, confirmed: readonly ConfirmedCard[]) {
    check(language && confirmed.length > 0 && confirmed.length <= 1000);
    return this.writeBatch(deck, language, async (lib) => {
      const seen = new ImportIndex(lib, language);
      const result: ImportResult = { added: 0, skipped: 0, failures: [] };
      for (const [index, input] of confirmed.entries()) {
        let message = "Check the word, translations and examples.";
        try {
          check(completeCard(input));
          const card = cleanCard(input);
          const front = text(card.word, 300);
          const meanings = readMeanings(
            card.meanings.map((meaning) => ({ ...meaning, id: this.id() })),
          );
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
          message = "Could not create the card. Check vault access and try again.";
          await this.createCard(deck, front, meanings[0].translations[0], undefined, meanings);
          seen.add(card);
          result.added++;
        } catch {
          result.failures.push({ index, message });
        }
      }
      return result;
    });
  }
  async saveGenerated(deck: string, language: string, suggestions: readonly Suggestion[]) {
    return this.writeBatch(deck, language, async (lib) => {
      const languageDecks = new Set(
        lib.decks.filter((d) => (d.language ?? "") === language).map((d) => d.id),
      );
      const cards = new Map<string, Card[]>();
      for (const card of lib.cards) {
        if (card.archived || !languageDecks.has(card.deck)) continue;
        const key = normalizeVocabulary(card.front);
        const list = cards.get(key) ?? [];
        list.push(card);
        cards.set(key, list);
      }
      const grouped = new Map<string, { word: string; meanings: Meaning[]; card?: Card }>();
      let duplicates = 0;
      for (const { word, ...content } of suggestions) {
        text(word, 300);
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
            await this.store.replace(
              card.path,
              card.raw,
              edit(card.raw, card.front, card.back, undefined, [...card.meanings, ...meanings]),
            );
            updated++;
          } else {
            await this.createCard(deck, word, meanings[0].translations[0], undefined, meanings);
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
    return ratings.map((r) => +apply(fsrs, item.card.id + ":f", item.state, r, at).dueAt - at);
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
      item.lastId ?? null,
      session,
      presentation,
    );
  }
  async commit(
    item: Item,
    event: Review,
    scope: StudyScope = { deckId: item.card.deck },
    mode: StudyMode = "all",
  ) {
    if (this.saving || this.deleting) throw new Problem("busy");
    this.saving = true;
    try {
      const path = `Flashcards/Reviews/${event.ratedAt.slice(0, 4)}/${event.ratedAt.slice(5, 7)}/${uuid(event.id)}.md`;
      const raw = eventNote(event);
      if (this.store.paths().includes(undoPath(event.id))) throw new Problem("changed");
      const verify = async () => {
        if ((await this.store.read(path)) !== raw) throw new Problem("duplicate", path);
      };
      if (this.store.paths().includes(path)) return await verify();
      const at = Date.parse(event.ratedAt);
      const lib = await load(this.store, at);
      if (
        !lib ||
        event.profileFingerprint !== lib.profile.fingerprint ||
        event.directionId !== item.card.id + ":f" ||
        !studyItems(scopedQueue(lib, at, scope), mode).some((i) => same(item, i))
      )
        throw new Problem("changed");
      apply(await engine, event.directionId, item.state, event.rating, at);
      try {
        await this.store.create(path, raw);
      } catch {
        // A host error can arrive after the write succeeded.
        await verify();
        return;
      }
      await verify();
    } finally {
      this.saving = false;
    }
  }
  async undo(item: Item, event: Review, scope: StudyScope) {
    if (this.saving || this.deleting) throw new Problem("busy");
    this.saving = true;
    try {
      const lib = await this.scan();
      if (!lib || event.profileFingerprint !== lib.profile.fingerprint)
        throw new Problem("changed");
      const path = undoPath(event.id);
      const raw = undoNote(lib.profile, event.id);
      const verify = async () => {
        if ((await this.store.read(path)) !== raw) throw new Problem("duplicate", path);
      };
      if (this.store.paths().includes(path)) return await verify();
      const deck = lib.study.get(item.card.deck)?.deck;
      const live = lib.study
        .get(item.card.deck)
        ?.items.find(({ card }) => card.id === item.card.id);
      const last = live?.reviews.at(-1);
      if (
        !deck ||
        ("deckId" in scope ? deck.id !== scope.deckId : (deck.language ?? "") !== scope.language) ||
        !live ||
        !last ||
        eventNote(last) !== eventNote(event) ||
        !same(item, { ...live, reviews: live.reviews.slice(0, -1) })
      )
        throw new Problem("changed");
      try {
        await this.store.create(path, raw);
      } catch {
        // Sync or the host can report an error after the marker was created.
        return await verify();
      }
      await verify();
    } finally {
      this.saving = false;
    }
  }
}
