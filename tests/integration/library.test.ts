import { it, expect } from "vitest";
import { Service, queue, load, type Store } from "../../src/library";
import { Problem, eventNote } from "../../src/codec";
import { dailyReviews, localDay, studyStreaks } from "../../src/activity";

async function setup() {
  let time = Date.parse("2026-03-08T06:59:30.000Z");
  let n = 0;
  const data = new Map<string, string>();
  const store: Store = {
    paths: () => [...data.keys()],
    empty: () => !data.size,
    async read(p) {
      const v = data.get(p);
      if (!v) throw Error("missing");
      return v;
    },
    async create(p, v) {
      if (data.has(p)) throw Error("exists");
      data.set(p, v);
    },
    async replace(p, expected, next) {
      if (data.get(p) !== expected) throw new Problem("changed");
      data.set(p, next);
    },
  };
  const service = new Service(
    store,
    () => time,
    () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  );
  await service.init("America/New_York");
  const deck = await service.deck("Español");
  await service.card(deck, "¿Qué?\nñ", "что");
  const lib = (await service.scan())!;
  const item = lib.items[0];
  const event = service.prepare(lib, item, "again", service.id());
  return { data, store, service, deck, lib, item, event, advance: (ms: number) => (time += ms) };
}
it("retries one event after failures before and after create; replay respects due across DST", async () => {
  const { store, service, item, event, advance, data, deck } = await setup();
  const create = store.create;
  store.create = async () => {
    throw Error("offline disk");
  };
  await expect(service.commit(item, event)).rejects.toThrow();
  expect(data.size).toBe(3);
  store.create = async (p, v) => {
    await create(p, v);
    throw Error("after write");
  };
  await service.commit(item, event);
  await service.commit(item, event);
  expect(data.size).toBe(4);
  const lib = (await load(store, service.now()))!;
  expect(queue(lib, advance(59999), deck).all).toHaveLength(0);
  expect(queue(lib, advance(1), deck).due).toHaveLength(1);
  expect(lib.items[0].state?.reps).toBe(1);
});
it("rejects concurrent and stale submissions; reopens after readback error", async () => {
  const { service, store, item, event, data } = await setup();
  const read = store.read;
  store.read = async (p) => {
    if (p.includes("Reviews")) throw Error("disk");
    return read(p);
  };
  const first = service.commit(item, event);
  await expect(service.commit(item, event)).rejects.toThrow("busy");
  await expect(first).rejects.toThrow("disk");
  store.read = read;
  await service.commit(item, event);
  await expect(service.commit(item, { ...event, id: service.id() })).rejects.toThrow("changed");
  expect(data.size).toBe(4);
});
it("preserves unknown fields, body and schedule after rename; protects external edits", async () => {
  const { service, item, event, data, deck } = await setup();
  await service.commit(item, event);
  const card = item.card;
  const raw =
    card.raw.replace(
      "pf_schema:",
      "custom: [one, two]\ntags: legacy scalar\ncategory: [old]\npf_schema:",
    ) + "# Private\n[[Link]]\n";
  data.set(card.path, raw);
  await expect(service.card(deck, "a", "b", card)).rejects.toThrow("changed");
  expect(data.get(card.path)).toBe(raw);
  const path = "Flashcards/Cards/moved.md";
  data.delete(card.path);
  data.set(path, raw);
  const latest = (await service.scan())!.items[0];
  await service.card(deck, "a\n---\nb", "yes", latest.card);
  const result = (await service.scan())!.items[0];
  expect(result.card.raw).toContain("custom: [ one, two ]");
  expect(result.card.raw).toContain("tags: legacy scalar");
  expect(result.card.raw).toContain("category: [ old ]");
  expect(result.card.tags).toEqual([]);
  expect(result.card.category).toBeUndefined();
  expect(result.card.raw.endsWith("# Private\n[[Link]]\n")).toBe(true);
  expect(result.card.id).toBe(card.id);
  expect(result.state).toEqual(latest.state);
});
it("replays concurrent events by instant then UUID, deduplicates, blocks conflicts", async () => {
  const { service, item, event, data, store } = await setup();
  const p = "Flashcards/Reviews/other.md";
  const other = { ...event, id: service.id(), rating: "good" as const };
  data.set(p, eventNote(other));
  data.set(p + "2.md", eventNote(event));
  data.set(p + "3.md", eventNote(other));
  const lib = (await service.scan())!;
  expect(lib.items[0].state?.reps).toBe(2);
  expect(lib.items[0].lastId).toBe(other.id);
  expect(lib.items[0].reviews.map((review) => review.id)).toEqual([event.id, other.id]);
  expect(lib.warnings).toBe(2);
  store.paths = () => [...data.keys()].reverse();
  expect((await service.scan())!.items).toEqual(lib.items);
  data.set(p, eventNote({ ...other, rating: "easy" }));
  await expect(service.scan()).rejects.toThrow("duplicate");
  data.set(p, "broken");
  await expect(service.scan()).rejects.toThrow("invalid");
  expect(data.get(item.card.path)).toBe(item.card.raw);
});
it("blocks unsupported, partial or changed profiles", async () => {
  const { data, service, item, event } = await setup();
  await service.commit(item, event);
  const path = "Flashcards/Profile.md";
  const raw = data.get(path)!;
  for (const changed of [
    raw.replace("America/New_York", "UTC"),
    raw.replace("pf_schema: 1", "pf_schema: 2"),
  ]) {
    data.set(path, changed);
    await expect(service.scan()).rejects.toThrow("invalid");
  }
  data.delete(path);
  await expect(service.scan()).rejects.toThrow("missing");
  await expect(service.init("UTC")).rejects.toThrow("changed");
});

it("isolates new queues, applies each deck's new limit, and handles empty decks", async () => {
  const { service, deck, item, event } = await setup();
  const english = await service.deck("English");
  const empty = await service.deck("Empty");
  await service.card(deck, "hola", "hello");
  await service.card(english, "hello", "hola");
  await service.card(english, "window", "ventana");
  let lib = (await service.scan())!;
  for (const id of [deck, english]) {
    const currentDeck = lib.decks.find((d) => d.id === id)!;
    await service.setDeckLimits(currentDeck, { newPerDay: 1 });
  }
  lib = (await service.scan())!;
  for (const id of [deck, english]) {
    expect(queue(lib, service.now(), id).all.map((i) => i.card.deck)).toEqual([id]);
  }
  expect(queue(lib, service.now(), empty)).toMatchObject({
    all: [],
    dueNow: 0,
    reviewedToday: 0,
  });
  expect(queue(lib, service.now(), "").all).toEqual([]);
  await service.commit(item, event);
  lib = (await service.scan())!;
  expect(queue(lib, service.now(), deck)).toMatchObject({ fresh: [], reviewedToday: 1 });
  expect(queue(lib, service.now(), english).fresh).toHaveLength(1);
  expect(queue(lib, service.now(), english).reviewedToday).toBe(0);
});

it("limits repeat answers independently and retains due and reviewed counts", async () => {
  const { service, deck, item, event, advance } = await setup();
  const english = await service.deck("English");
  await service.card(deck, "hola", "hello");
  await service.card(english, "hello", "hola");
  await service.commit(item, event);
  let lib = (await service.scan())!;
  const session = service.id();
  for (const id of [deck, english]) {
    await service.setDeckLimits(
      lib.decks.find((d) => d.id === id)!,
      { reviewPerDay: 1 },
    );
    const fresh = queue(lib, service.now(), id).fresh[0];
    await service.commit(fresh, service.prepare(lib, fresh, "again", session));
    lib = (await service.scan())!;
  }
  advance(60000);
  lib = (await service.scan())!;
  const spanishDue = queue(lib, service.now(), deck).due;
  expect(spanishDue).toHaveLength(1);
  expect(spanishDue.every((i) => i.card.deck === deck)).toBe(true);
  const englishDue = queue(lib, service.now(), english).due;
  expect(englishDue.map((i) => i.card.deck)).toEqual([english]);
  await service.commit(spanishDue[0], service.prepare(lib, spanishDue[0], "again", session));
  advance(60000);
  lib = (await service.scan())!;
  expect(queue(lib, service.now(), deck)).toMatchObject({ due: [], dueNow: 2, reviewedToday: 3 });
  expect(queue(lib, service.now(), english)).toMatchObject({ dueNow: 1, reviewedToday: 1 });
  expect(queue(lib, service.now(), english).all).toEqual(englishDue);
  const limitedItem = lib.items.find((i) => i.card.id === spanishDue[0].card.id)!;
  await expect(
    service.commit(limitedItem, service.prepare(lib, limitedItem, "again", session)),
  ).rejects.toThrow("changed");
  advance(24 * 60 * 60000);
  lib = (await service.scan())!;
  expect(queue(lib, service.now(), deck).due).toHaveLength(1);
  expect(queue(lib, service.now(), deck).reviewedToday).toBe(0);
});

it("keeps completed reviews in global daily totals when the source card is missing", async () => {
  const { service, data, deck, item, event, advance } = await setup();
  await service.commit(item, event);
  data.set("Flashcards/Reviews/duplicate.md", eventNote(event));
  let lib = (await service.scan())!;
  expect(lib.reviewedToday).toBe(1);
  expect(lib.study.get(deck)).toMatchObject({ cardCount: 1, reviewedToday: 1 });

  data.delete(item.card.path);
  lib = (await service.scan())!;
  expect(lib.reviewedToday).toBe(1);
  expect(lib.study.get(deck)).toMatchObject({ cardCount: 0, reviewedToday: 0 });

  advance(24 * 60 * 60000);
  expect((await service.scan())!.reviewedToday).toBe(0);
});

it("derives activity from committed unique reviews and follows current deck membership", async () => {
  const { service, data, deck, item, event } = await setup();
  const english = await service.deck("English");
  const count = async (deckId?: string) => {
    const lib = (await service.scan())!;
    return dailyReviews(lib.activity, service.now(), "2025-09-08", deckId).get("2026-03-08") ?? 0;
  };
  expect(await count()).toBe(0);
  await service.commit(item, event);
  data.set("Flashcards/Reviews/duplicate.md", eventNote(event));
  expect(await count()).toBe(1);
  expect(await count(deck)).toBe(1);
  expect(await count(english)).toBe(0);

  const { path, raw } = item.card;
  data.set(path, raw.replace(`deck_id: ${deck}`, `deck_id: ${english}`));
  expect(await count(deck)).toBe(0);
  expect(await count(english)).toBe(1);
  data.delete(path);
  expect(await count(english)).toBe(0);
  expect(await count()).toBe(1);
});

it("derives independent global and deck streaks from completed reviews", async () => {
  const { service, item, event, advance } = await setup();
  await service.commit(item, event);
  const english = await service.deck("English");
  await service.card(english, "window", "окно");

  const now = advance(24 * 60 * 60000);
  const before = (await service.scan())!;
  const englishItem = before.items.find(({ card }) => card.deck === english)!;
  await service.commit(englishItem, service.prepare(before, englishItem, "good", service.id()));

  const after = (await service.scan())!;
  const today = localDay(after.profile.day, now);
  const streaks = (deckId?: string) =>
    studyStreaks(dailyReviews(after.activity, now, undefined, deckId), today);
  expect(streaks()).toEqual({ current: 2, longest: 2 });
  expect(streaks(item.card.deck)).toEqual({ current: 1, longest: 1 });
  expect(streaks(english)).toEqual({ current: 1, longest: 1 });
});

it("loads old settings and history unchanged when a deck overrides or clears its limits", async () => {
  const { data, service, deck, item, event, advance } = await setup();
  const profilePath = "Flashcards/Profile.md";
  const oldProfile = data.get(profilePath);
  const legacyEvent = {
    ...event,
    profileFingerprint: "0c3732a683a837b5b0044a2dfcc150c07e9d9bbd39e519a248fb4a788bd5b7b4",
  };
  const eventPath = "Flashcards/Reviews/legacy.md";
  const rawEvent = eventNote(legacyEvent);
  data.set(eventPath, rawEvent);
  advance(60000);
  for (let i = 0; i < 21; i++) await service.card(deck, `front ${i}`, `back ${i}`);
  const lib = (await service.scan())!;
  const previous = queue(lib, service.now(), deck);
  expect(previous.fresh).toHaveLength(19);
  expect(previous.due[0].state).toMatchObject({ reps: 1, dueAt: new Date(service.now()) });
  expect(previous.reviewedToday).toBe(1);

  const original = lib.decks[0];
  data.set(original.path, original.raw + "Deck notes\n");
  await expect(service.setDeckLimits(original, { newPerDay: 0 })).rejects.toThrow("changed");
  const edited = (await service.scan())!.decks[0];
  await expect(service.setDeckLimits(edited, { newPerDay: -1 })).rejects.toThrow("invalid");
  await service.setDeckLimits(edited, { newPerDay: 0, reviewPerDay: 0 });
  const limited = (await service.scan())!;
  expect(queue(limited, service.now(), deck)).toMatchObject({
    all: [],
    dueNow: 1,
    reviewedToday: 1,
  });
  expect(limited.items.find((i) => i.card.id === item.card.id)).toEqual(previous.due[0]);
  await service.setDeckLimits(limited.decks[0], {});
  const restored = (await service.scan())!;
  expect(queue(restored, service.now(), deck)).toEqual(previous);
  expect(data.get(original.path)).toBe(original.raw + "Deck notes\n");
  expect(data.get(profilePath)).toBe(oldProfile);
  expect(data.get(eventPath)).toBe(rawEvent);
});
