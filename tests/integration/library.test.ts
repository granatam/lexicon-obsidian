import { it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  StudyQueues,
  studyItems,
  studyProgress,
  languageDeletion,
  type Store,
} from "../../src/library";
import { LibraryService } from "../../src/library-service";
import { Problem, cardNote, eventNote, type Review } from "../../src/codec";
import { writeCardPack } from "../../src/card-packs";
import type { ConfirmedCard } from "../../src/import";
import {
  cardsStudiedToday,
  localDay,
  studyActivityCounts,
  currentStreak,
} from "../../src/activity";
import {
  snapshotEntries,
  initialWords,
  defaultSessionOptions,
  nextEntry,
} from "../../src/study-session";
import {
  indexVocabulary,
  filterVocabulary,
  sortVocabulary,
  type VocabularyStatus,
} from "../../src/vocabulary";

beforeEach(() => {
  vi.stubEnv("TZ", "America/New_York");
});
afterEach(() => vi.unstubAllEnvs());
function required<T>(value: T | undefined | null) {
  if (value == null) throw new Error("Missing test fixture");
  return value;
}
async function scan(service: LibraryService) {
  return required(await service.scan());
}

async function setup(packed = false) {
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
    async trash(p, expected) {
      if (data.get(p) !== expected) throw new Problem("changed");
      data.delete(p);
    },
  };
  const service = new LibraryService(
    store,
    () => time,
    () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  );
  await service.init("America/New_York");
  const deck = await service.deck("Español");
  const content = { front: "¿Qué?\nñ", back: "что" };
  if (packed) {
    await service.card(deck, content);
  } else {
    const legacy = service.id();
    await store.create(
      `Flashcards/Cards/${deck}/${legacy}.md`,
      cardNote(legacy, deck, time, content),
    );
  }
  const lib = await scan(service);
  const item = lib.items[0];
  const event = service.prepare(lib, item, "again", service.id());
  return { data, store, service, deck, lib, item, event, advance: (ms: number) => (time += ms) };
}
function imported(topicId: string, word: string, ...translations: string[]): ConfirmedCard {
  return {
    topicId,
    word,
    reviewedOverlap: false,
    meanings: [{ translations, examples: [] }],
  };
}

it("writes confirmed edits as new Markdown cards with independent senses and no study history", async () => {
  const { service, store, data, deck, item } = await setup();
  const scans = vi.spyOn(store, "paths");
  const edited = {
    ...imported(deck, "  banco  "),
    hint: "  A place to keep money  ",
    meanings: [
      {
        translations: ["bank", "financial institution"],
        examples: ["Voy al banco.", "Otro banco."],
      },
      { translations: ["bench"], examples: ["Un banco de madera."], context: "Seat" },
    ],
  };
  expect(
    await service.importCards("es", [edited, imported(deck, "café con leche", "milky coffee")]),
  ).toEqual({ added: 2, addedTopics: [deck], skipped: 0, failures: [] });
  expect(scans).toHaveBeenCalledOnce();
  const lib = await scan(service);
  const saved = required(lib.cards.find((card) => card.front === "banco"));
  expect(saved).toMatchObject({
    deck,
    back: "bank",
    structured: true,
    meanings: edited.meanings,
    hint: "A place to keep money",
  });
  expect(saved.meanings[0].id).not.toBe(saved.meanings[1].id);
  expect(saved.path).toBe(`Flashcards/Cards/${deck}/pack-1.md`);
  expect(data.get(saved.path)).toContain("café con leche");
  expect(saved.raw).toContain("pf_schema: 1");
  expect(data.get(item.card.path)).toBe(item.card.raw);
  expect(lib.activity).toEqual([]);
  expect(lib.study.get(deck)).toMatchObject({ cardCount: 3, newToday: 0, reviewedToday: 0 });
  expect(new StudyQueues(lib, service.now()).get({ deckId: deck }).fresh).toHaveLength(3);
  expect(lib.items.every((i) => !i.state && !i.reviews.length)).toBe(true);
  expect([...data.keys()].some((p) => p.startsWith("Flashcards/Reviews/"))).toBe(false);
});

it("checks existing and batch duplicates across the destination language without merging homonyms", async () => {
  const { service, deck, item, data } = await setup();
  const target = await service.deck("From notes", "es");
  const other = await service.deck("Different language", "en");
  await service.card(other, { front: "banco", back: "bank" });
  const cards = [
    imported(target, "**¿QUÉ?** ñ", "что"),
    imported(target, "banco", "bank"),
    imported(deck, "BANCO", "bank"),
    imported(deck, "banco", "bench"),
    imported(target, "café", "coffee", "cafe"),
    imported(deck, "cafe\u0301", "cafe", "Coffee"),
    imported(target, "banco", "bank", "lender"),
  ];
  const result = await service.importCards("es", cards);
  expect(result).toMatchObject({
    added: 3,
    addedTopics: [target, deck],
    skipped: 3,
    failures: [{ index: 6 }],
  });
  expect(data.get(item.card.path)).toBe(item.card.raw);
  expect((await scan(service)).study.get(deck)?.cardCount).toBe(2);
  expect(await service.importCards("es", [{ ...cards[6], reviewedOverlap: true }])).toEqual({
    added: 1,
    addedTopics: [target],
    skipped: 0,
    failures: [],
  });
  expect((await scan(service)).study.get(target)?.cardCount).toBe(3);
});

it("continues after bad cards and write failures, verifies late success and safely retries", async () => {
  const { service, deck, store } = await setup();
  const replace = store.replace;
  const cards = [
    imported(deck, "sol", "sun"),
    imported(deck, "mar", "sea"),
    imported(deck, "luz", "light"),
    imported(deck, "vacío", ""),
    imported(deck, "casa", "home", "HOME"),
    imported(deck, "nube", "cloud"),
  ];
  store.replace = async (path, before, raw) => {
    if (raw.includes("front: mar")) throw Error("not written");
    await replace(path, before, raw);
    if (!before.includes("front: luz") && raw.includes("front: luz"))
      throw Error("already written");
  };
  expect(await service.importCards("es", cards)).toMatchObject({
    added: 3,
    skipped: 0,
    failures: [{ index: 1 }, { index: 3 }, { index: 4 }],
  });
  store.replace = replace;
  cards[3] = imported(deck, "vacío", "empty");
  cards[4] = imported(deck, "casa", "house");
  expect(await service.importCards("es", cards)).toEqual({
    added: 3,
    addedTopics: [deck],
    skipped: 3,
    failures: [],
  });
  expect(await service.importCards("es", cards)).toEqual({
    added: 0,
    addedTopics: [],
    skipped: 6,
    failures: [],
  });
  expect((await scan(service)).cards).toHaveLength(7);
});

it("creates proposed topics only for eligible cards and reuses them on retry", async () => {
  const { service, store, deck } = await setup();
  const proposed = (newTopic: string, word: string, translation: string): ConfirmedCard => ({
    newTopic,
    word,
    reviewedOverlap: false,
    meanings: [{ translations: [translation], examples: [] }],
  });
  const existing = proposed("ESPAÑOL", "tren", "train");
  const first = proposed("Café", "café", "coffee");
  const second = proposed("CAFE\u0301", "té", "tea");
  const duplicate = proposed("Unused", "tren", "train");
  const replace = store.replace;
  store.replace = async (path, before, raw) => {
    if (path.includes("/Cards/") && raw.includes("front: té")) throw Error("not written");
    await replace(path, before, raw);
  };
  const result = await service.importCards("es", [existing, first, second, duplicate]);
  const newDeck = required((await scan(service)).decks.find(({ name }) => name === "Café"));
  expect(result).toMatchObject({
    added: 2,
    addedTopics: [deck, newDeck.id],
    skipped: 1,
    failures: [{ index: 2 }],
  });
  store.replace = replace;
  expect(await service.importCards("es", [second])).toMatchObject({ addedTopics: [newDeck.id] });
  const lib = await scan(service);
  expect(lib.decks).toHaveLength(2);
  expect(lib.study.get(newDeck.id)).toMatchObject({ cardCount: 2 });
});

it("rejects a stale destination and concurrent batches", async () => {
  const { service, deck, lib, data } = await setup();
  const other = await service.deck("Still Spanish", "es");
  const changed = imported(deck, "día", "day");
  const original = lib.decks[0];
  data.set(original.path, original.raw.replace(/\n---\n$/, "\nfront_language: en\n---\n"));
  await expect(
    service.importCards("es", [imported(other, "sol", "sun"), changed]),
  ).rejects.toMatchObject({
    code: "changed",
  });
  expect((await scan(service)).study.get(other)?.cardCount).toBe(0);
  const first = service.importCards("en", [changed]);
  await expect(service.importCards("en", [changed])).rejects.toMatchObject({ code: "busy" });
  expect((await first).added).toBe(1);
});

it("keeps a batch exclusive until it finishes and rejects an outdated deletion plan", async () => {
  const { service, deck, lib } = await setup();
  const plan = languageDeletion(lib, "es");
  if (!plan) throw new Error("Missing Spanish workspace");
  const batch = service.importCards("es", [imported(deck, "estrella", "star")]);
  const edit = service.renameTopic(lib.decks[0], "Space");
  const remove = service.deleteLanguage(plan);
  await Promise.all([expect(edit).rejects.toThrow("busy"), expect(remove).rejects.toThrow("busy")]);
  expect(await batch).toMatchObject({ added: 1 });
  await expect(service.deleteLanguage(plan)).rejects.toThrow("changed");
  expect((await scan(service)).cards).toHaveLength(2);
});

it("compares whole senses independently of order and never stores extraction labels", async () => {
  const { service, deck } = await setup();
  const meanings = [
    { translations: ["bank", "lender"], examples: ["banco"], generated: true, context: "Finance" },
    { translations: ["bench"], examples: [], generated: false },
  ];
  const input = { ...imported(deck, "banco"), meanings, page: 3, uncertain: true };
  const reordered = {
    ...input,
    meanings: [meanings[1], { ...meanings[0], translations: ["Lender", "BANK"], examples: [] }],
  };
  const regrouped = imported(deck, "banco", "bank", "lender", "bench");
  const result = await service.importCards("es", [input, reordered, regrouped]);
  expect(result).toMatchObject({ added: 1, skipped: 1, failures: [{ index: 2 }] });
  const saved = (await scan(service)).cards.find((card) => card.front === "banco");
  expect(saved?.raw).toContain("Finance");
  expect(saved?.raw).not.toMatch(/generated|uncertain|page/);
});

it("filters by actual review eligibility and coverage without changing study order", async () => {
  const { service, item, event, advance, deck } = await setup();
  await service.commit(item, event);
  advance(60000);
  const other = await service.deck("Food", "es");
  await service.card(other, { front: "agua", back: "water" });
  const lib = await scan(service);
  const rows = indexVocabulary(lib.items, "es");
  const due = new Set(
    new StudyQueues(lib, service.now()).get({ deckId: deck }).due.map(({ card }) => card.id),
  );
  const filter = (status: VocabularyStatus) =>
    filterVocabulary(rows, status, due).map((row) => row.front);
  expect(filter("New")).toEqual(["agua"]);
  expect(filter("Introduced")).toEqual(["¿Qué? ñ"]);
  expect(filter("To practice")).toEqual(filter("Introduced"));
  expect(sortVocabulary(rows, "Recently added", new Intl.Collator("es"))[0].front).toBe("agua");
  expect(filter("All")).toEqual(["¿Qué? ñ", "agua"]);
});
it("uses device midnight with a legacy profile and keeps the review chain intact", async () => {
  const { service, item, event, deck, data, advance } = await setup();
  await service.commit(item, event);
  const original = await scan(service);
  const files = [...data];
  vi.stubEnv("TZ", "America/Los_Angeles");
  const west = await scan(service);
  expect(west.activity[0].date).toBe("2026-03-07");
  expect(west.study.get(deck)?.newToday).toBe(1);
  advance(60 * 60 * 1000 + 30000);
  const midnight = await scan(service);
  expect(midnight.study.get(deck)?.newToday).toBe(0);
  expect(midnight.profile.fingerprint).toBe(original.profile.fingerprint);
  expect(midnight.items[0].state).toEqual(original.items[0].state);
  expect([...data]).toEqual(files);
});
it("adds generated senses without changing an existing card ID, topic, or schedule", async () => {
  const { service, item, event, deck } = await setup();
  await service.commit(item, event);
  const [before] = (await scan(service)).items;
  const suggestions = [
    { word: "¿Qué? ñ", translations: ["что"], examples: [] },
    {
      word: "¿Qué? ñ",
      translations: ["pardon", " **Pardon** ", "what was that"],
      examples: ["¿Qué? No te oigo."],
    },
    { word: "perdón", translations: ["pardon"], examples: [] },
  ];
  expect(await service.saveGenerated(deck, "es", suggestions)).toEqual({
    added: 1,
    updated: 1,
    duplicates: 1,
    incomplete: false,
  });
  const after = required(
    (await scan(service)).items.find((value) => value.card.id === item.card.id),
  );
  expect(after.reviews).toEqual(before.reviews);
  expect(after.state).toEqual(before.state);
  expect(after.card.deck).toBe(deck);
  expect(after.card.meanings[0].id).toBe(item.card.id);
  expect(after.card.meanings[1].translations).toEqual(["pardon", "what was that"]);
  expect(await service.saveGenerated(deck, "es", suggestions)).toMatchObject({
    added: 0,
    updated: 0,
    duplicates: 3,
  });
});
it("deduplicates across a language and resumes a partial topic save without duplicate writes", async () => {
  const { service, store, deck } = await setup();
  const target = await service.deck("City", "es");
  await service.card(deck, { front: "banco", back: "bank" });
  const create = store.create;
  const replace = store.replace;
  let writes = 0;
  let fail = true;
  store.create = async (path, raw) => {
    writes++;
    await create(path, raw);
  };
  store.replace = async (path, before, raw) => {
    writes++;
    if (fail) throw Error("offline disk");
    await replace(path, before, raw);
  };
  const entries = [
    { word: "banco", translations: ["bank"], examples: [] },
    { word: "banco", translations: ["bench"], examples: ["Me senté en un banco."] },
    { word: "acera", translations: ["sidewalk", "pavement"], examples: [] },
  ];
  expect(await service.saveGenerated(target, "es", entries)).toEqual({
    added: 1,
    updated: 0,
    duplicates: 1,
    incomplete: true,
  });
  fail = false;
  expect(await service.saveGenerated(target, "es", entries)).toEqual({
    added: 1,
    updated: 0,
    duplicates: 2,
    incomplete: false,
  });
  expect(writes).toBe(3);
  const lib = await scan(service);
  expect(lib.study.get(target)?.cardCount).toBe(2);
  expect(lib.study.get(target)?.items.every((item) => item.state === undefined)).toBe(true);
  expect(lib.study.get(deck)?.items.find(({ card }) => card.front === "banco")?.card.back).toBe(
    "bank",
  );
});
it("counts each rated card once across modes and mixed directions, including after replay and undo", async () => {
  const { service, item, advance } = await setup();
  const english = await service.deck("Expressions", "en");
  await service.card(english, { front: "How are you?", back: "¿Qué tal?" });
  const today = async () => {
    const lib = await scan(service);
    const now = service.now();
    const date = localDay(lib.profile.day, now);
    return {
      cards: cardsStudiedToday(lib.activity, date, now),
      answers: studyActivityCounts(lib.activity, now).get(date) ?? 0,
    };
  };
  await service.preview(item);
  expect(await today()).toEqual({ cards: 0, answers: 0 });
  const lib = await scan(service);
  const entries = snapshotEntries(lib.items, "mixed", () => 0);
  expect(new Set(entries.map((entry) => entry.direction)).size).toBe(2);
  for (const { item, direction } of entries) {
    const event = service.prepare(lib, item, "again", service.id(), {
      mode: "flashcards",
      direction,
    });
    await service.commit(item, event);
  }
  advance(60000);
  const next = await scan(service);
  const repeated = required(next.items.find((entry) => entry.card.id === item.card.id));
  const retry = service.prepare(next, repeated, "good", service.id(), {
    mode: "type",
    direction: repeated.reviews[0].promptDirection === "forward" ? "reverse" : "forward",
  });
  await service.commit(repeated, retry);
  expect(await today()).toEqual({ cards: 2, answers: 3 });
  await service.undo(repeated, retry, { deckId: repeated.card.deck });
  expect(await today()).toEqual({ cards: 2, answers: 2 });
  advance(21 * 60 * 60 * 1000 - 30000); // Midnight after the DST jump.
  expect(await today()).toEqual({ cards: 0, answers: 0 });
  const tomorrow = await scan(service);
  const [phrase] = required(tomorrow.study.get(english)).items;
  const rating = service.prepare(tomorrow, phrase, "good", service.id());
  await service.commit(phrase, rating);
  expect(await today()).toEqual({ cards: 1, answers: 1 });
  await service.undo(phrase, rating, { deckId: english });
  expect(await today()).toEqual({ cards: 0, answers: 0 });
});
it("replays overlapping activity by language across local midnight and excludes undone answers", async () => {
  const { service, item, event, advance, data } = await setup();
  const english = await service.deck("English", "en");
  await service.card(english, { front: "window", back: "an opening in a wall" });
  await service.commit(item, event);

  const rateEnglish = async () => {
    const lib = await scan(service);
    const [item] = required(lib.study.get(english)).items;
    const event = service.prepare(lib, item, "good", service.id());
    await service.commit(item, event);
    return { item, event };
  };
  await rateEnglish();
  advance(21 * 60 * 60 * 1000 + 30000); // Midnight after the spring-forward day in New York.
  const latest = await rateEnglish();
  const counts = async (language?: string) =>
    [...studyActivityCounts((await scan(service)).activity, service.now(), language)].sort();
  expect(await counts()).toEqual([
    ["2026-03-08", 2],
    ["2026-03-09", 1],
  ]);
  expect(await counts("es")).toEqual([["2026-03-08", 1]]);
  expect(await counts("en")).toEqual([
    ["2026-03-08", 1],
    ["2026-03-09", 1],
  ]);
  expect(await counts("fr")).toEqual([]);
  expect(currentStreak(new Map(await counts()), "2026-03-09")).toBe(2);
  expect(currentStreak(new Map(await counts("es")), "2026-03-09")).toBe(1);

  await service.undo(latest.item, latest.event, { language: "en" });
  expect(await counts()).toEqual([["2026-03-08", 2]]);
  expect(await counts("en")).toEqual([["2026-03-08", 1]]);
  const deckPath = `Flashcards/Decks/${english}.md`;
  data.set(deckPath, required(data.get(deckPath)).replace("archived: false", "archived: true"));
  expect(await counts("en")).toEqual([["2026-03-08", 1]]);
  data.delete(deckPath);
  expect(await counts("")).toEqual([["2026-03-08", 1]]);
  expect(await counts()).toEqual([["2026-03-08", 2]]);
});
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
  const lib = await scan(service);
  expect(new StudyQueues(lib, advance(59999)).get({ deckId: deck }).all).toHaveLength(0);
  expect(new StudyQueues(lib, advance(1)).get({ deckId: deck }).due).toHaveLength(1);
  expect(lib.items[0].state?.reps).toBe(1);
});
it("keeps a clock-skewed word in the catalog and local duplicate checks, outside the queue", async () => {
  const { service, data, deck, item, event, advance } = await setup();
  const ratedAt = new Date(service.now() + 301_000).toISOString();
  data.set("Flashcards/Reviews/future.md", eventNote({ ...event, ratedAt }));
  const lib = await scan(service);
  expect(lib.warnings).toBe(1);
  expect(lib.study.get(deck)).toMatchObject({
    cardCount: 1,
    items: [],
    newToday: 0,
    reviewedToday: 0,
  });
  expect(new StudyQueues(lib, service.now()).get({ language: "es" }).all).toEqual([]);
  expect(cardsStudiedToday(lib.activity, lib.day, service.now())).toBe(0);
  expect(
    await service.importCards("es", [imported(deck, item.card.front, item.card.back)]),
  ).toEqual({
    added: 0,
    addedTopics: [],
    skipped: 1,
    failures: [],
  });
  advance(301_000);
  const current = await scan(service);
  expect(current.items[0].state?.reps).toBe(1);
  expect(cardsStudiedToday(current.activity, current.day, service.now())).toBe(1);
});
it("snapshots mixed directions in scope and reloads presentation metadata on the same schedule", async () => {
  const { service, item, deck } = await setup();
  await service.card(deck, { front: "manzana", back: "apple" });
  const other = await service.deck("English");
  await service.card(other, { front: "apple", back: "manzana" });
  const lib = await scan(service);
  const queue = new StudyQueues(lib, service.now()).get({ language: "es" }).all;
  const entries = snapshotEntries(queue, "mixed", () => 0);
  expect(entries.map((entry) => entry.direction)).toEqual(["reverse", "forward"]);
  expect(entries.every((entry) => entry.item.card.deck === deck)).toBe(true);
  expect(snapshotEntries([item], "mixed", () => 0.9)[0].direction).toBe("reverse");
  const event = service.prepare(lib, item, "good", service.id(), {
    mode: "type",
    direction: "reverse",
  });
  await service.commit(item, event, { language: "es" });
  const reloaded = required(
    (await scan(service)).items.find((entry) => entry.card.id === item.card.id),
  );
  expect(reloaded.reviews).toEqual([event]);
  expect(reloaded.reviews[0]).toMatchObject({
    studyMode: "type",
    promptDirection: "reverse",
    directionId: `${item.card.id}:f`,
  });
  expect(reloaded.state?.reps).toBe(1);
});
it("finishes untouched session entries before repeats and keeps their original directions", async () => {
  const { service, deck, advance } = await setup();
  await service.card(deck, { front: "agua", back: "water" });
  const lib = await scan(service);
  const session = { id: service.id(), entries: snapshotEntries(lib.items, "mixed", () => 0) };
  const [first, second] = session.entries;
  await service.commit(first.item, service.prepare(lib, first.item, "again", session.id));
  advance(60_000);
  const updated = await scan(service);
  const queue = new StudyQueues(updated, service.now()).get({ deckId: deck });
  const practiced = new Set([first.item.card.id]);
  expect(nextEntry(session, queue, practiced)).toEqual(second);
  await service.commit(second.item, service.prepare(updated, second.item, "easy", session.id));
  practiced.add(second.item.card.id);
  const remaining = new StudyQueues(await scan(service), service.now()).get({ deckId: deck });
  expect(nextEntry(session, remaining, practiced)).toMatchObject({
    item: { card: first.item.card },
    direction: first.direction,
  });
  expect(nextEntry({ ...session, id: service.id() }, remaining, practiced)).toBeUndefined();
});

it("replays an undone rating out of the scheduler and history after reload, and allows re-rating", async () => {
  const { service, item, event, deck, data, advance } = await setup();
  const scope = { deckId: deck };
  await service.commit(item, event);
  advance(60000);
  const reviewed = await scan(service);
  const due = reviewed.items[0];
  const repeat = service.prepare(reviewed, due, "good", event.sessionId);
  await service.commit(due, repeat);
  await expect(service.undo(item, event, scope)).rejects.toThrow("changed");

  await service.undo(due, repeat, scope);
  await service.undo(due, repeat, scope);
  const restored = await scan(service);
  expect(restored.items[0]).toEqual(due);
  expect(restored.activity).toEqual(reviewed.activity);
  expect(new StudyQueues(restored, service.now()).get({ deckId: deck }).due).toEqual([due]);
  expect(
    [...data.keys()].filter((path) => path.startsWith("Flashcards/Reviews/Undo/")),
  ).toHaveLength(1);
  await expect(service.commit(due, repeat)).rejects.toThrow("changed");

  const replacement = service.prepare(restored, due, "easy", event.sessionId);
  await service.commit(due, replacement);
  expect((await scan(service)).items[0].reviews.map(({ id }) => id)).toEqual([
    event.id,
    replacement.id,
  ]);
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
  await expect(service.card(deck, { front: "a", back: "b" }, card)).rejects.toThrow("changed");
  expect(data.get(card.path)).toBe(raw);
  const path = "Flashcards/Cards/moved.md";
  data.delete(card.path);
  data.set(path, raw);
  const latest = (await scan(service)).items[0];
  await service.card(
    deck,
    {
      front: "a\n---\nb",
      back: "yes",
      details: {
        hint: "A cue",
        example: "A short example",
        exampleTranslation: "An English note",
      },
    },
    latest.card,
  );
  const result = (await scan(service)).items[0];
  expect(result.card.raw).toContain("custom: [ one, two ]");
  expect(result.card.raw).toContain("tags: legacy scalar");
  expect(result.card.raw).toContain("category: [ old ]");
  expect(result.card.raw.endsWith("# Private\n[[Link]]\n")).toBe(true);
  expect(result.card.id).toBe(card.id);
  expect(result.card).toMatchObject({
    hint: "A cue",
    example: "A short example",
    exampleTranslation: "An English note",
  });
  expect(result.state).toEqual(latest.state);
  expect(result.reviews).toEqual(latest.reviews);
});

it("reopens a packed card with its exact Markdown and existing review progress", async () => {
  const { service, item, event, data, store, deck } = await setup(true);
  await service.commit(item, event);
  const before = await scan(service);
  const card = item.card;
  const original =
    card.raw.replace("pf_schema:", "custom: [one, two]\npf_schema:").replaceAll("\n", "\r\n") +
    "# Private notes\r\n````\r\n\\````\n[[Link]]\r";
  data.set(card.path, writeCardPack(card.path, deck, [{ ...card, raw: original }]).raw);
  const after = await scan(new LibraryService(store, service.now, service.id));
  expect(after.cards).toEqual([{ ...card, raw: original }]);
  expect(after.items[0].state).toEqual(before.items[0].state);
  expect(after.items[0].reviews).toEqual(before.items[0].reviews);
  expect(after.activity).toEqual(before.activity);
});

it("adds, edits, reviews and deletes one packed card without rewriting the other cards", async () => {
  const { service, store, data, deck } = await setup(true);
  await service.card(deck, { front: "agua", back: "water" });
  const before = await scan(service);
  const [first, second] = before.cards;
  expect(first.path).toBe(second.path);
  await service.card(deck, { front: "agua", back: "still water" }, second);
  const edited = await scan(service);
  expect(edited.cards[0]).toEqual(first);
  const target = required(edited.items.find(({ card }) => card.id === second.id));
  const raw = data.get(second.path);
  await service.commit(target, service.prepare(edited, target, "good", service.id()));
  expect(data.get(second.path)).toBe(raw);
  await service.deleteVocabulary(target.card, [target.card]);
  expect((await scan(service)).cards).toEqual([first]);

  // An external write between reading a pack and replacing it must win.
  const replace = store.replace;
  store.replace = async (path, expected, next) => {
    data.set(path, expected.replace("back: что", "back: какое"));
    await replace(path, expected, next);
  };
  await expect(service.card(deck, { front: "changed", back: "what" }, first)).rejects.toThrow(
    "changed",
  );
  expect((await scan(service)).cards[0].back).toBe("какое");
});

it("groups 120 short cards in one file and refuses divergent copies from sync", async () => {
  const { service, deck, item, data } = await setup(true);
  const original = item.card;
  const entries = Array.from({ length: 119 }, (_, index) =>
    imported(deck, `Word ${index}`, "Translation"),
  );
  expect(await service.importCards("es", entries)).toMatchObject({ added: 119 });
  const lib = await scan(service);
  expect([...lib.cardPacks.values()].map(({ cards }) => cards.length)).toEqual([120]);
  const conflict = `Flashcards/Cards/${deck}/pack-2.md`;
  const changed = { ...original, raw: original.raw.replace("back: что", "back: другое") };
  data.set(conflict, writeCardPack(conflict, deck, [changed]).raw);
  await expect(service.scan()).rejects.toMatchObject({ code: "duplicate" });
});

it("splits a large topic by file size in UTF-8 bytes", async () => {
  const { service, deck } = await setup(true);
  const text = "é".repeat(8000);
  for (let index = 0; index < 7; index++) {
    await service.card(deck, {
      front: text,
      back: text,
      details: { hint: text, example: text, exampleTranslation: text },
    });
  }
  const lib = await scan(service);
  expect([...lib.cardPacks.values()].map(({ cards }) => cards.length)).toEqual([7, 1]);
});
it("groups recognizable legacy decks without rewriting them and follows external language edits", async () => {
  const { service, item, event, deck, lib, data } = await setup();
  await service.commit(item, event);
  const original = lib.decks[0];
  expect(original.language).toBe("es");
  expect(data.get(original.path)).not.toContain("front_language");
  const english = await service.deck("English — Vocabulary");
  await service.card(english, { front: "hello", back: "hola" });
  const other = await service.deck("Engineering");
  const russianTitle = await service.deck("Испанский A2");
  const before = await scan(service);
  expect(before.decks.find((d) => d.id === english)?.language).toBe("en");
  expect(before.decks.find((d) => d.id === other)?.language).toBeUndefined();
  expect(before.decks.find((d) => d.id === russianTitle)?.language).toBe("es");
  data.set(original.path, original.raw.replace(/\n---\n$/, "\nfront_language: en\n---\n"));
  const moved = await scan(service);
  expect(moved.decks.find((d) => d.id === deck)?.language).toBe("en");
  expect(moved.items.find(({ card }) => card.id === item.card.id)).toEqual(
    before.items.find(({ card }) => card.id === item.card.id),
  );
  expect(studyActivityCounts(moved.activity, service.now(), "en").get(moved.day)).toBe(1);
  expect(moved.items.filter((item) => item.state)).toHaveLength(1);
});
it("merges eligible topics by study order and rejects a word moved outside the session language", async () => {
  const { service, event, item, advance, data } = await setup();
  await service.commit(item, event);
  const travel = await service.deck("Travel", "es");
  const english = await service.deck("Phrases", "en");
  await service.card(travel, { front: "tren", back: "train" });
  await service.card(travel, { front: "vuelo", back: "flight" });
  await service.card(english, { front: "station", back: "estación" });
  const before = await scan(service);
  const topic = required(before.decks.find((deck) => deck.id === travel));
  await service.setDeckLimits(topic, { newPerDay: 1 });
  const lib = await scan(service);
  const scope = { language: "es" };
  const at = advance(60000);
  const study = new StudyQueues(lib, at).get(scope);
  expect(study.all.map(({ card }) => card.front)).toEqual(["¿Qué?\nñ", "tren"]);
  expect(studyItems(study, "scheduled").map(({ card }) => card.front)).toEqual(["¿Qué?\nñ"]);
  expect(studyItems(study, "new").map(({ card }) => card.front)).toEqual(["tren"]);
  const fresh = Array(206).fill(study.fresh[0]);
  const many = { ...study, fresh, all: [...study.due, ...fresh] };
  expect(initialWords(many, defaultSessionOptions)).toHaveLength(25);
  expect(initialWords(many, defaultSessionOptions)[0]).toBe(study.due[0]);
  expect(initialWords(many, { ...defaultSessionOptions, size: "All" })).toHaveLength(207);
  expect(new StudyQueues(lib, at).get({ deckId: travel }).all).toEqual(study.fresh);
  const next = study.fresh[0];
  const answer = service.prepare(lib, next, "easy", service.id());
  await expect(service.commit(next, answer, scope, "scheduled")).rejects.toThrow("changed");
  const destination = required(lib.study.get(travel)).deck;
  data.set(destination.path, destination.raw.replace("front_language: es", "front_language: en"));
  await expect(service.commit(next, answer, scope)).rejects.toThrow("changed");
});
it("keeps decks available when two synced language notes claim the same code", async () => {
  const { service, data } = await setup();
  await service.addLanguage("fr");
  const plan = required(languageDeletion(await scan(service), "fr"));
  const original = required(plan.note);
  const id = service.id();
  data.set(`Flashcards/Languages/${id}.md`, original.raw.replace(original.id, id));
  const loaded = await scan(service);
  expect(loaded.languageConflicts.has("fr")).toBe(true);
  expect(loaded.languages.has("fr")).toBe(false);
  expect(loaded.items).toHaveLength(1);
  await expect(service.addLanguage("fr")).rejects.toThrow("duplicate");
  await expect(service.deleteLanguage(plan)).rejects.toThrow("duplicate");
});
it("adds a catalog language once without seeding topics or accepting custom codes", async () => {
  const { service, lib } = await setup();
  await expect(service.addLanguage("xyz")).rejects.toThrow("invalid");
  await expect(service.addLanguage("nl")).rejects.toThrow("invalid");
  await expect(service.addLanguage("es")).rejects.toThrow("duplicate");
  const added = service.addLanguage("fr");
  await expect(service.addLanguage("fr")).rejects.toThrow("busy");
  await added;
  await expect(service.addLanguage("fr")).rejects.toThrow("duplicate");
  const reloaded = await scan(service);
  expect([...reloaded.languages.keys()]).toEqual(["fr"]);
  expect(reloaded.languages.get("fr")?.name).toBe("French");
  expect(reloaded.decks).toEqual(lib.decks);
  expect(reloaded.items).toEqual(lib.items);
});
it("deletes only the confirmed language and its words, including archived topics", async () => {
  const { service, item, event, data } = await setup();
  await service.commit(item, event);
  await service.addLanguage("fr");
  const original = required(languageDeletion(await scan(service), "fr"));
  const frenchDeck = await service.deck("French verbs", "fr");
  await service.card(frenchDeck, { front: "bonjour", back: "hello" });
  await expect(service.deleteLanguage(original)).rejects.toThrow("changed");
  const path = `Flashcards/Decks/${frenchDeck}.md`;
  data.set(path, required(data.get(path)).replace("archived: false", "archived: true"));
  const expected = new Map(data);
  const current = required(languageDeletion(await scan(service), "fr"));
  expect(current.topics).toHaveLength(1);
  expect(current.words).toHaveLength(1);
  for (const { path } of [...current.topics, ...current.words, required(current.note)])
    expected.delete(path);
  await service.deleteLanguage(current);
  expect(
    new Map([...data].filter(([path]) => !path.startsWith("Flashcards/DeletedWords/"))),
  ).toEqual(expected);
});
it("removes a built-in workspace until it is re-added, preserving study history", async () => {
  const { service, item, event } = await setup();
  await service.commit(item, event);
  await service.deleteLanguage(required(languageDeletion(await scan(service), "es")));
  const removed = await scan(service);
  expect(removed.profile.hiddenLanguages.has("es")).toBe(true);
  expect(removed.decks).toHaveLength(0);
  expect(removed.items).toHaveLength(0);
  expect(removed.warnings).toBe(0);
  expect(removed.activity).toEqual([expect.objectContaining({ language: "es" })]);
  await service.addLanguage("es");
  const readded = await scan(service);
  expect(readded.profile.hiddenLanguages.has("es")).toBe(false);
  expect(readded.decks).toHaveLength(0);
});
it("persists study defaults without invalidating reviews and keeps topic overrides", async () => {
  const { service, item, event, lib, deck, advance } = await setup();
  await service.commit(item, event);
  await service.card(deck, { front: "hola", back: "hello" });
  const at = advance(60_000);
  await service.setStudyDefaults(lib.profile, { newPerDay: 0, reviewPerDay: 0 });
  const updated = await scan(service);
  expect(updated.profile.fingerprint).toBe(lib.profile.fingerprint);
  expect(updated.activity).toHaveLength(1);
  expect(new StudyQueues(updated, at).get({ deckId: deck }).all).toHaveLength(0);
  await expect(service.setStudyDefaults(lib.profile, { newPerDay: 5 })).rejects.toThrow("changed");
  await service.setDeckLimits(updated.decks[0], { newPerDay: 2, reviewPerDay: 1 });
  const overridden = await scan(service);
  expect(new StudyQueues(overridden, at).get({ deckId: deck }).fresh).toHaveLength(1);
  expect(new StudyQueues(overridden, at).get({ deckId: deck }).due).toHaveLength(1);
});
it("replays concurrent events by instant then UUID, deduplicates, blocks conflicts", async () => {
  const { service, item, event, data, store } = await setup();
  const p = "Flashcards/Reviews/other.md";
  const other = { ...event, id: service.id(), rating: "good" as const };
  data.set(p, eventNote(other));
  data.set(p + "2.md", eventNote(event));
  data.set(p + "3.md", eventNote(other));
  const lib = await scan(service);
  expect(lib.items[0].state?.reps).toBe(2);
  expect(service.prepare(lib, lib.items[0], "good", service.id()).previousEventId).toBe(other.id);
  expect(lib.items[0].reviews.map((review) => review.id)).toEqual([event.id, other.id]);
  expect(lib.warnings).toBe(2);
  store.paths = () => [...data.keys()].reverse();
  expect((await scan(service)).items).toEqual(lib.items);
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
  const raw = required(data.get(path));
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
  await service.card(deck, { front: "hola", back: "hello" });
  await service.card(english, { front: "hello", back: "hola" });
  await service.card(english, { front: "window", back: "ventana" });
  let lib = await scan(service);
  for (const id of [deck, english]) {
    const currentDeck = required(lib.decks.find((d) => d.id === id));
    await service.setDeckLimits(currentDeck, { newPerDay: 1 });
  }
  lib = await scan(service);
  const queues = new StudyQueues(lib, service.now());
  for (const deckId of [deck, english]) {
    expect(queues.get({ deckId }).all.map((i) => i.card.deck)).toEqual([deckId]);
  }
  expect(queues.get({ deckId: empty }).all).toEqual([]);
  expect(queues.get({ deckId: "" }).all).toEqual([]);
  await service.commit(item, event);
  lib = await scan(service);
  const updated = new StudyQueues(lib, service.now());
  expect(updated.get({ deckId: deck }).fresh).toEqual([]);
  expect(lib.study.get(deck)?.reviewedToday).toBe(1);
  expect(updated.get({ deckId: english }).fresh).toHaveLength(1);
  expect(lib.study.get(english)?.reviewedToday).toBe(0);
});

it("limits repeat answers independently and retains due and reviewed counts", async () => {
  const { service, deck, item, event, advance } = await setup();
  const english = await service.deck("English");
  await service.card(deck, { front: "hola", back: "hello" });
  await service.card(english, { front: "hello", back: "hola" });
  await service.commit(item, event);
  let lib = await scan(service);
  const session = service.id();
  for (const id of [deck, english]) {
    await service.setDeckLimits(required(lib.decks.find((d) => d.id === id)), { reviewPerDay: 1 });
    const fresh = new StudyQueues(lib, service.now()).get({ deckId: id }).fresh[0];
    await service.commit(fresh, service.prepare(lib, fresh, "again", session));
    lib = await scan(service);
  }
  advance(60000);
  lib = await scan(service);
  const spanishDue = new StudyQueues(lib, service.now()).get({ deckId: deck }).due;
  expect(spanishDue).toHaveLength(1);
  expect(spanishDue.every((i) => i.card.deck === deck)).toBe(true);
  const englishDue = new StudyQueues(lib, service.now()).get({ deckId: english }).due;
  expect(englishDue.map((i) => i.card.deck)).toEqual([english]);
  await service.commit(spanishDue[0], service.prepare(lib, spanishDue[0], "again", session));
  advance(60000);
  lib = await scan(service);
  const limited = new StudyQueues(lib, service.now());
  expect(limited.get({ deckId: deck }).due).toEqual([]);
  expect(
    lib.study.get(deck)?.items.filter((i) => i.state && +i.state.dueAt <= service.now()),
  ).toHaveLength(2);
  expect(lib.study.get(deck)?.reviewedToday).toBe(3);
  expect(lib.study.get(english)?.reviewedToday).toBe(1);
  expect(limited.get({ deckId: english }).all).toEqual(englishDue);
  const limitedItem = required(lib.items.find((i) => i.card.id === spanishDue[0].card.id));
  await expect(
    service.commit(limitedItem, service.prepare(lib, limitedItem, "again", session)),
  ).rejects.toThrow("changed");
  advance(24 * 60 * 60000);
  lib = await scan(service);
  expect(new StudyQueues(lib, service.now()).get({ deckId: deck }).due).toHaveLength(1);
  expect(lib.study.get(deck)?.reviewedToday).toBe(0);
});

it("keeps completed reviews in global daily totals when the source card is missing", async () => {
  const { service, data, deck, item, event, advance } = await setup();
  await service.commit(item, event);
  data.set("Flashcards/Reviews/duplicate.md", eventNote(event));
  let lib = await scan(service);
  expect(cardsStudiedToday(lib.activity, lib.day, service.now())).toBe(1);
  expect(lib.study.get(deck)).toMatchObject({ cardCount: 1, reviewedToday: 1 });

  data.delete(item.card.path);
  lib = await scan(service);
  expect(cardsStudiedToday(lib.activity, lib.day, service.now())).toBe(1);
  expect(lib.study.get(deck)).toMatchObject({ cardCount: 0, reviewedToday: 0 });

  advance(24 * 60 * 60000);
  const next = await scan(service);
  expect(cardsStudiedToday(next.activity, next.day, service.now())).toBe(0);
});

it("replays out-of-order repeats once and counts past answers under the current language", async () => {
  const { service, data, deck, item, event, advance } = await setup();
  const english = await service.deck("English");
  const count = async (language?: string) => {
    const lib = await scan(service);
    return studyActivityCounts(lib.activity, service.now(), language).get("2026-03-08") ?? 0;
  };
  expect(await count()).toBe(0);
  await service.commit(item, event);
  const history: Review[] = [event];
  for (const rating of ["hard", "good", "easy", "again"] as const) {
    history.push({
      ...event,
      id: service.id(),
      ratedAt: new Date(advance(1)).toISOString(),
      rating,
      previousEventId: history[history.length - 1].id,
    });
  }
  for (const review of history.slice(1).reverse())
    data.set(`Flashcards/Reviews/${review.id}.md`, eventNote(review));
  data.set("Flashcards/Reviews/duplicate.md", eventNote(history[1]));
  const snapshot = await scan(service);
  expect(snapshot.items[0].reviews).toEqual(history);
  expect(snapshot.items[0].state?.reps).toBe(5);
  expect(snapshot.warnings).toBe(1);
  expect(snapshot.study.get(deck)?.newToday).toBe(1);
  expect(cardsStudiedToday(snapshot.activity, snapshot.day, service.now())).toBe(1);
  expect(studyActivityCounts(snapshot.activity, service.now() - 1).get(snapshot.day)).toBe(4);
  expect(await count()).toBe(5);
  expect(await count("es")).toBe(5);
  expect(await count("en")).toBe(0);

  const { path, raw } = item.card;
  data.set(path, raw.replace(`deck_id: ${deck}`, `deck_id: ${english}`));
  expect(await count("es")).toBe(0);
  expect(await count("en")).toBe(5);
  data.delete(path);
  expect(await count("en")).toBe(0);
  expect(await count("")).toBe(5);
  expect(await count()).toBe(5);
});

it("derives independent global and language streaks from completed reviews", async () => {
  const { service, item, event, advance } = await setup();
  await service.commit(item, event);
  const english = await service.deck("English");
  await service.card(english, { front: "window", back: "окно" });

  const now = advance(24 * 60 * 60000);
  const before = await scan(service);
  const englishItem = required(before.items.find(({ card }) => card.deck === english));
  await service.commit(englishItem, service.prepare(before, englishItem, "good", service.id()));

  const after = await scan(service);
  const today = localDay(after.profile.day, now);
  const streak = (language?: string) =>
    currentStreak(studyActivityCounts(after.activity, now, language), today);
  expect(streak()).toBe(2);
  expect(streak("es")).toBe(1);
  expect(streak("en")).toBe(1);
});

it("replays both learning steps and restores the last due card on undo", async () => {
  const { service, item, event, deck, advance } = await setup();
  await service.commit(item, event);
  const scope = { deckId: deck };
  async function rateAfter(delay: number) {
    const before = await scan(service);
    const queues = (at: number) => new StudyQueues(before, at).get(scope);
    expect(queues(advance(delay - 1)).all).toEqual([]);
    const [due] = queues(advance(1)).due;
    expect(due.card.id).toBe(item.card.id);
    const next = service.prepare(before, due, "good", event.sessionId);
    await service.commit(due, next);
    return { due, next };
  }
  await rateAfter(60_000);
  const { due, next } = await rateAfter(600_000);
  const graduated = await scan(service);
  expect(graduated.items[0].state?.reps).toBe(3);
  expect(graduated.items[0].state?.dueAt).toEqual(new Date(service.now() + 86_400_000));
  expect(graduated.study.get(deck)).toMatchObject({ newToday: 1, reviewedToday: 3 });
  await service.undo(due, next, scope);
  const restored = await scan(service);
  expect(new StudyQueues(restored, service.now()).get(scope).due).toEqual([due]);
  expect(restored.study.get(deck)).toMatchObject({ newToday: 1, reviewedToday: 2 });
});

it("calculates vocabulary coverage for a topic and across its language's topics", async () => {
  const { service, item, event, deck, advance } = await setup();
  await service.commit(item, event);
  await service.card(deck, { front: "manzana", back: "apple" });
  const otherSpanish = await service.deck("Food", "es");
  await service.card(otherSpanish, { front: "pan", back: "bread" });
  const emptyTopic = await service.deck("Empty", "es");
  const english = await service.deck("English");
  await service.card(english, { front: "window", back: "ventana" });
  const unrated = await scan(service);
  const bread = required(unrated.items.find(({ card }) => card.deck === otherSpanish));
  await service.commit(bread, service.prepare(unrated, bread, "easy", service.id()));
  const topic = { deckId: deck };
  const language = { language: "es" };
  const topicCoverage = { introduced: 1, total: 2, fraction: 1 / 2 };
  const languageCoverage = { introduced: 2, total: 3, fraction: 2 / 3 };
  const empty = { introduced: 0, total: 0, fraction: 0 };

  const beforeDue = await scan(service);
  expect(new StudyQueues(beforeDue, service.now()).get(topic).due).toHaveLength(0);
  expect(studyProgress(beforeDue, topic)).toEqual(topicCoverage);
  expect(studyProgress(beforeDue, language)).toEqual(languageCoverage);
  expect(studyProgress(beforeDue, { deckId: emptyTopic })).toEqual(empty);
  expect(studyProgress(beforeDue, { language: "fr" })).toEqual(empty);

  advance(60_000);
  const due = await scan(service);
  expect(new StudyQueues(due, service.now()).get(topic).due).toHaveLength(1);
  expect(studyProgress(due, topic)).toEqual(topicCoverage);
  expect(studyProgress(due, language)).toEqual(languageCoverage);

  await service.setStudyDefaults(due.profile, { newPerDay: 0, reviewPerDay: 0 });
  const paused = await scan(service);
  expect(new StudyQueues(paused, service.now()).get(language).all).toEqual([]);
  expect(studyProgress(paused, topic)).toEqual(topicCoverage);
  expect(studyProgress(paused, language)).toEqual(languageCoverage);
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
  for (let i = 0; i < 21; i++) await service.card(deck, { front: `front ${i}`, back: `back ${i}` });
  const lib = await scan(service);
  const previous = new StudyQueues(lib, service.now()).get({ deckId: deck });
  expect(previous.fresh).toHaveLength(19);
  expect(previous.due[0].state).toMatchObject({ reps: 1, dueAt: new Date(service.now()) });
  expect(lib.study.get(deck)?.reviewedToday).toBe(1);

  const original = lib.decks[0];
  data.set(original.path, original.raw + "Deck notes\n");
  await expect(service.setDeckLimits(original, { newPerDay: 0 })).rejects.toThrow("changed");
  const edited = (await scan(service)).decks[0];
  await expect(service.setDeckLimits(edited, { newPerDay: -1 })).rejects.toThrow("invalid");
  await service.setDeckLimits(edited, { newPerDay: 0, reviewPerDay: 0 });
  const limited = await scan(service);
  expect(new StudyQueues(limited, service.now()).get({ deckId: deck }).all).toEqual([]);
  expect(limited.study.get(deck)?.reviewedToday).toBe(1);
  expect(limited.items.find((i) => i.card.id === item.card.id)).toEqual(previous.due[0]);
  await service.setDeckLimits(limited.decks[0], {});
  const restored = await scan(service);
  expect(new StudyQueues(restored, service.now()).get({ deckId: deck })).toEqual(previous);
  expect(data.get(original.path)).toBe(original.raw + "Deck notes\n");
  expect(data.get(profilePath)).toBe(oldProfile);
  expect(data.get(eventPath)).toBe(rawEvent);

  await service.setStudyDefaults(restored.profile, { newPerDay: 0, reviewPerDay: 0 });
  const paused = await scan(service);
  expect(new StudyQueues(paused, service.now()).get({ deckId: deck }).all).toEqual([]);
  await service.setDeckLimits(paused.decks[0], {
    newPerDay: "unlimited",
    reviewPerDay: "unlimited",
  });
  const uncapped = await scan(service);
  expect(uncapped.decks[0].limits).toEqual({
    newPerDay: "unlimited",
    reviewPerDay: "unlimited",
  });
  const reopened = new StudyQueues(uncapped, service.now()).get({ deckId: deck });
  expect(reopened.due).toEqual(previous.due);
  expect(reopened.fresh).toHaveLength(21);
});
