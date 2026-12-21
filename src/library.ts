import {
  Problem,
  check,
  edit,
  editDeckLimits,
  eventNote,
  markdown,
  note,
  profile,
  profileNote,
  readEvent,
  review,
  text,
  uuid,
  type Card,
  type Deck,
  type DeckLimits,
  type Profile,
  type Review,
} from "./codec";
import { apply, engine, ratings, type Grade, type State } from "./scheduler";
import { localDay, type ActivityReview } from "./activity";

export interface Store {
  paths(): string[];
  empty(): boolean;
  read(path: string): Promise<string>;
  create(path: string, raw: string): Promise<void>;
  replace(path: string, expected: string, next: string): Promise<void>;
}
const settings = "Flashcards/Profile.md";
export type Item = { card: Card; state?: State; reviews: readonly Review[]; lastId?: string };
type DeckStudy = {
  deck: Deck;
  items: Item[];
  cardCount: number;
  newToday: number;
  reviewedToday: number;
};
type RatedActivity = ActivityReview & { readonly rating: Grade; readonly first: boolean };
export type Library = {
  profile: Profile;
  decks: Deck[];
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
    (limits?.reviewPerDay ?? Infinity) - (reviewedToday - newToday),
  );
  const dueNow = pool.filter((i) => i.state && +i.state.dueAt <= at);
  const due = dueNow.slice(0, reviewRemaining);
  const fresh = pool.filter((i) => !i.state).slice(0, newRemaining);
  return { due, fresh, all: [...due, ...fresh], dueNow: dueNow.length, reviewedToday };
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
  const decks: Deck[] = [],
    cards: Card[] = [],
    events = new Map<string, Review>(),
    ids = new Set<string>();
  let warnings = 0;
  for (const path of paths) {
    if (path === settings) continue;
    try {
      const raw = await store.read(path);
      check(raw.length <= 262144);
      if (path.startsWith("Flashcards/Reviews/")) {
        const event = readEvent(raw, p);
        const old = events.get(event.id);
        if (old) {
          if (eventNote(old) !== eventNote(event)) throw new Problem("duplicate", path);
          warnings++;
        }
        events.set(event.id, event);
      } else {
        const n = note(path, raw);
        if (ids.has(n.id)) throw new Problem("duplicate", path);
        ids.add(n.id);
        if (n.type === "card") cards.push(n);
        else if (!n.archived) decks.push(n);
      }
    } catch (e) {
      if (e instanceof Problem && e.path) throw e;
      throw new Problem("invalid", path);
    }
  }
  const fsrs = await engine;
  const groups = new Map<string, Review[]>();
  for (const event of events.values()) {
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
        ratedAt,
        date,
        deckId: card?.deck,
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
      warnings++;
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
  return { profile: p, decks, items, warnings, reviewedToday, study, activity };
}
export function same(a: Item, b: Item | undefined) {
  return (
    b?.card.raw === a.card.raw &&
    a.reviews.length === b.reviews.length &&
    JSON.stringify(a.reviews) === JSON.stringify(b.reviews)
  );
}
export class Service {
  private saving = false;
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
  async deck(name: string) {
    const lib = await this.scan();
    check(lib);
    name = text(name.trim(), 160);
    if (lib.decks.some((d) => d.name.normalize().toLowerCase() === name.normalize().toLowerCase()))
      throw new Problem("duplicate");
    const id = uuid(this.id());
    await this.store.create(
      `Flashcards/Decks/${id}.md`,
      markdown({ pf_type: "deck", id, name, archived: false }),
    );
    return id;
  }
  async setDeckLimits(deck: Deck, limits: DeckLimits) {
    await this.store.replace(deck.path, deck.raw, editDeckLimits(deck.raw, limits));
  }
  async card(deck: string, front: string, back: string, old?: Card) {
    const lib = await this.scan();
    check(lib?.decks.some((d) => d.id === deck));
    text(front);
    text(back);
    if (old) {
      if (
        !lib?.items.some(
          (i) => i.card.id === old.id && i.card.path === old.path && i.card.deck === deck,
        )
      )
        throw new Problem("changed");
      await this.store.replace(old.path, old.raw, edit(old.raw, front, back));
    } else {
      const id = uuid(this.id());
      await this.store.create(
        `Flashcards/Cards/${uuid(deck)}/${id}.md`,
        markdown({
          pf_type: "flashcard",
          id,
          deck_id: deck,
          kind: "basic",
          front,
          back,
          archived: false,
          created_at: new Date(this.now()).toISOString(),
        }),
      );
    }
  }
  async preview(item: Item) {
    const fsrs = await engine,
      at = this.now();
    return ratings.map((r) => +apply(fsrs, item.card.id + ":f", item.state, r, at).dueAt - at);
  }
  prepare(lib: Library, item: Item, rating: Grade, session: string) {
    return review(
      lib.profile,
      this.id(),
      item.card.id,
      new Date(this.now()).toISOString(),
      rating,
      item.lastId ?? null,
      session,
    );
  }
  async commit(item: Item, event: Review) {
    if (this.saving) throw new Problem("busy");
    this.saving = true;
    try {
      const path = `Flashcards/Reviews/${event.ratedAt.slice(0, 4)}/${event.ratedAt.slice(5, 7)}/${uuid(event.id)}.md`;
      const raw = eventNote(event);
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
        !queue(lib, at, item.card.deck).all.some((i) => same(item, i))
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
}
