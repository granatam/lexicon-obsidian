import { it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  Service,
  queue,
  scopedQueue,
  studyItems,
  load,
  languageDeletion,
  type Store,
} from "../../src/library";
import { Problem, eventNote } from "../../src/codec";
import {
  cardsStudiedToday,
  dailyReviews,
  localDay,
  studyActivityCounts,
  studyStreaks,
} from "../../src/activity";
import { snapshotEntries, initialWords, defaultSessionOptions } from "../../src/study-session";
import {
  indexVocabulary,
  matchVocabulary,
  sortVocabulary,
  type VocabularyFilters,
} from "../../src/vocabulary";

beforeEach(() => {
  vi.stubEnv("TZ", "America/New_York");
});
afterEach(() => vi.unstubAllEnvs());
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
    async trash(p, expected) {
      if (data.get(p) !== expected) throw new Problem("changed");
      data.delete(p);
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
function imported(word: string, ...translations: string[]) {
  return {
    word,
    reviewedOverlap: false,
    meanings: [{ translations, examples: [] as string[] }],
  };
}

it("writes confirmed edits as new Markdown cards with independent senses and no study history", async () => {
  const { service, store, data, deck, item } = await setup();
  const scan = vi.spyOn(service, "scan");
  const edited = {
    ...imported("  banco  "),
    meanings: [
      {
        translations: ["bank", "financial institution"],
        examples: ["Voy al banco.", "Otro banco."],
      },
      { translations: ["bench"], examples: ["Un banco de madera."], context: "Seat" },
    ],
  };
  expect(
    await service.importCards(deck, "es", [edited, imported("café con leche", "milky coffee")]),
  ).toEqual({ added: 2, skipped: 0, failures: [] });
  expect(scan).toHaveBeenCalledOnce();
  const lib = (await load(store, service.now()))!;
  const saved = lib.cards.find((card) => card.front === "banco")!;
  expect(saved).toMatchObject({ deck, back: "bank", structured: true, meanings: edited.meanings });
  expect(saved.meanings[0].id).not.toBe(saved.meanings[1].id);
  expect(saved.path).toBe(`Flashcards/Cards/${deck}/${saved.id}.md`);
  expect(saved.raw).toContain("pf_schema: 1");
  expect(data.get(item.card.path)).toBe(item.card.raw);
  expect(lib.activity).toEqual([]);
  expect(lib.study.get(deck)).toMatchObject({ cardCount: 3, newToday: 0, reviewedToday: 0 });
  expect(queue(lib, service.now(), deck).fresh).toHaveLength(3);
  expect(lib.items.every((i) => !i.state && !i.lastId && !i.reviews.length)).toBe(true);
  expect([...data.keys()].some((p) => p.startsWith("Flashcards/Reviews/"))).toBe(false);
});

it("checks existing and batch duplicates across the destination language without merging homonyms", async () => {
  const { service, deck, item, data } = await setup();
  const target = await service.deck("From notes", "es");
  const other = await service.deck("Different language", "en");
  await service.card(other, "banco", "bank");
  const cards = [
    imported("**¿QUÉ?** ñ", "что"),
    imported("banco", "bank"),
    imported("BANCO", "bank"),
    imported("banco", "bench"),
    imported("café", "coffee", "cafe"),
    imported("cafe\u0301", "cafe", "Coffee"),
    imported("banco", "bank", "lender"),
  ];
  const result = await service.importCards(target, "es", cards);
  expect(result).toMatchObject({ added: 3, skipped: 3, failures: [{ index: 6 }] });
  expect(data.get(item.card.path)).toBe(item.card.raw);
  expect((await service.scan())!.study.get(deck)?.cardCount).toBe(1);
  expect(await service.importCards(target, "es", [{ ...cards[6], reviewedOverlap: true }])).toEqual(
    { added: 1, skipped: 0, failures: [] },
  );
  expect((await service.scan())!.study.get(target)?.cardCount).toBe(4);
});

it("continues after bad cards and write failures, verifies late success and safely retries", async () => {
  const { service, deck, store } = await setup();
  const create = store.create;
  const cards = [
    imported("sol", "sun"),
    imported("mar", "sea"),
    imported("luz", "light"),
    imported("vacío", ""),
    imported("casa", "home", "HOME"),
    imported("nube", "cloud"),
  ];
  store.create = async (path, raw) => {
    if (raw.includes("front: mar")) throw Error("not written");
    await create(path, raw);
    if (raw.includes("front: luz")) throw Error("already written");
  };
  expect(await service.importCards(deck, "es", cards)).toMatchObject({
    added: 3,
    skipped: 0,
    failures: [{ index: 1 }, { index: 3 }, { index: 4 }],
  });
  store.create = create;
  cards[3] = imported("vacío", "empty");
  cards[4] = imported("casa", "house");
  expect(await service.importCards(deck, "es", cards)).toEqual({
    added: 3,
    skipped: 3,
    failures: [],
  });
  expect(await service.importCards(deck, "es", cards)).toEqual({
    added: 0,
    skipped: 6,
    failures: [],
  });
  expect((await service.scan())!.cards).toHaveLength(7);
});

it("rejects a stale destination and concurrent batches", async () => {
  const { service, deck, lib } = await setup();
  const batch = [imported("día", "day")];
  await service.moveDeck(lib.decks[0], "en");
  await expect(service.importCards(deck, "es", batch)).rejects.toMatchObject({ code: "changed" });
  const first = service.importCards(deck, "en", batch);
  await expect(service.importCards(deck, "en", batch)).rejects.toMatchObject({ code: "busy" });
  expect((await first).added).toBe(1);
});

it("filters by actual review eligibility and coverage without changing study order", async () => {
  const { service, item, event, advance, deck } = await setup();
  await service.commit(item, event);
  advance(60000);
  const other = await service.deck("Food", "es");
  await service.card(other, "agua", "water");
  const lib = (await service.scan())!;
  const rows = indexVocabulary(lib.items, "es");
  const due = new Set(queue(lib, service.now(), deck).due.map(({ card }) => card.id));
  const filter = (status: VocabularyFilters["status"], topic = "") =>
    matchVocabulary(rows, "", { status, topic }, "es", due).map((row) => row.front);
  expect(filter("New")).toEqual(["agua"]);
  expect(filter("Introduced")).toEqual(["¿Qué? ñ"]);
  expect(filter("To practice")).toEqual(filter("Introduced"));
  expect(filter("To practice", other)).toEqual([]);
  expect(sortVocabulary(rows, "Recently added", new Intl.Collator("es"))[0].front).toBe("agua");
  expect(filter("All")).toEqual(["¿Qué? ñ", "agua"]);
});
it("uses device midnight with a legacy profile and keeps the review chain intact", async () => {
  const { service, item, event, deck, data, advance } = await setup();
  await service.commit(item, event);
  const original = (await service.scan())!;
  const files = [...data];
  vi.stubEnv("TZ", "America/Los_Angeles");
  const west = (await service.scan())!;
  expect(west.activity[0].date).toBe("2026-03-07");
  expect(west.study.get(deck)?.newToday).toBe(1);
  advance(60 * 60 * 1000 + 30000);
  const midnight = (await service.scan())!;
  expect(midnight.study.get(deck)?.newToday).toBe(0);
  expect(midnight.profile.fingerprint).toBe(original.profile.fingerprint);
  expect(midnight.items[0].state).toEqual(original.items[0].state);
  expect([...data]).toEqual(files);
});
it("adds generated senses without changing an existing card ID, topic, or schedule", async () => {
  const { service, item, event, deck } = await setup();
  await service.commit(item, event);
  const [before] = (await service.scan())!.items;
  const suggestions = [
    { word: "¿Qué? ñ", translations: ["что"], examples: [] },
    { word: "¿Qué? ñ", translations: ["pardon", "what was that"], examples: ["¿Qué? No te oigo."] },
    { word: "perdón", translations: ["pardon"], examples: [] },
  ];
  expect(await service.saveGenerated(deck, "es", suggestions)).toEqual({
    added: 1,
    updated: 1,
    duplicates: 1,
    incomplete: false,
  });
  const after = (await service.scan())!.items.find((value) => value.card.id === item.card.id)!;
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
  await service.card(deck, "banco", "bank");
  const create = store.create;
  let writes = 0;
  let fail = true;
  store.create = async (path, raw) => {
    writes++;
    if (fail && writes === 2) throw Error("offline disk");
    await create(path, raw);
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
  const lib = (await service.scan())!;
  expect(lib.study.get(target)?.cardCount).toBe(2);
  expect(lib.study.get(target)?.items.every((item) => item.state === undefined)).toBe(true);
  expect(lib.study.get(deck)?.items.find(({ card }) => card.front === "banco")?.card.back).toBe(
    "bank",
  );
});
it("counts each rated card once across modes and mixed directions, including after replay and undo", async () => {
  const { service, item, advance } = await setup();
  const english = await service.deck("Expressions", "en");
  await service.card(english, "How are you?", "¿Qué tal?");
  const today = async () => {
    const lib = (await service.scan())!;
    const now = service.now();
    const date = localDay(lib.profile.day, now);
    return {
      cards: cardsStudiedToday(lib.activity, date, now),
      answers: studyActivityCounts(lib.activity, now).get(date) ?? 0,
    };
  };
  await service.preview(item);
  expect(await today()).toEqual({ cards: 0, answers: 0 });
  const lib = (await service.scan())!;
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
  const next = (await service.scan())!;
  const repeated = next.items.find((entry) => entry.card.id === item.card.id)!;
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
  const tomorrow = (await service.scan())!;
  const [phrase] = tomorrow.study.get(english)!.items;
  const rating = service.prepare(tomorrow, phrase, "good", service.id());
  await service.commit(phrase, rating);
  expect(await today()).toEqual({ cards: 1, answers: 1 });
  await service.undo(phrase, rating, { deckId: english });
  expect(await today()).toEqual({ cards: 0, answers: 0 });
});
it("replays overlapping activity by language across local midnight and excludes undone answers", async () => {
  const { store, service, item, event, advance, data } = await setup();
  const english = await service.deck("English", "en");
  await service.card(english, "window", "an opening in a wall");
  await service.commit(item, event);

  const rateEnglish = async () => {
    const lib = (await service.scan())!;
    const [item] = lib.study.get(english)!.items;
    const event = service.prepare(lib, item, "good", service.id());
    await service.commit(item, event);
    return { item, event };
  };
  await rateEnglish();
  advance(21 * 60 * 60 * 1000 + 30000); // Midnight after the spring-forward day in New York.
  const latest = await rateEnglish();
  const counts = async (language?: string) =>
    [
      ...studyActivityCounts((await load(store, service.now()))!.activity, service.now(), language),
    ].sort();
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
  expect(studyStreaks(new Map(await counts()), "2026-03-09").current).toBe(2);
  expect(studyStreaks(new Map(await counts("es")), "2026-03-09").current).toBe(1);

  await service.undo(latest.item, latest.event, { language: "en" });
  expect(await counts()).toEqual([["2026-03-08", 2]]);
  expect(await counts("en")).toEqual([["2026-03-08", 1]]);
  const deckPath = `Flashcards/Decks/${english}.md`;
  data.set(deckPath, data.get(deckPath)!.replace("archived: false", "archived: true"));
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
  const lib = (await load(store, service.now()))!;
  expect(queue(lib, advance(59999), deck).all).toHaveLength(0);
  expect(queue(lib, advance(1), deck).due).toHaveLength(1);
  expect(lib.items[0].state?.reps).toBe(1);
});
it("snapshots mixed directions in scope and reloads presentation metadata on the same schedule", async () => {
  const { service, item, deck } = await setup();
  await service.card(deck, "manzana", "apple");
  const other = await service.deck("English");
  await service.card(other, "apple", "manzana");
  const lib = (await service.scan())!;
  const queue = scopedQueue(lib, service.now(), { language: "es" }).all;
  const entries = snapshotEntries(queue, "mixed", () => 0);
  expect(entries.map((entry) => entry.direction)).toEqual(["reverse", "forward"]);
  expect(entries.every((entry) => entry.item.card.deck === deck)).toBe(true);
  expect(snapshotEntries([item], "mixed", () => 0.9)[0].direction).toBe("reverse");
  const event = service.prepare(lib, item, "good", service.id(), {
    mode: "type",
    direction: "reverse",
  });
  await service.commit(item, event, { language: "es" });
  const reloaded = (await service.scan())!.items.find((entry) => entry.card.id === item.card.id)!;
  expect(reloaded.reviews).toEqual([event]);
  expect(reloaded.reviews[0]).toMatchObject({
    studyMode: "type",
    promptDirection: "reverse",
    directionId: `${item.card.id}:f`,
  });
  expect(reloaded.state?.reps).toBe(1);
});
it("replays an undone rating out of the scheduler and history after reload, and allows re-rating", async () => {
  const { service, item, event, deck, data, advance } = await setup();
  const scope = { deckId: deck };
  await service.commit(item, event);
  advance(60000);
  const reviewed = (await service.scan())!;
  const due = reviewed.items[0];
  const repeat = service.prepare(reviewed, due, "good", event.sessionId);
  await service.commit(due, repeat);
  await expect(service.undo(item, event, scope)).rejects.toThrow("changed");

  await service.undo(due, repeat, scope);
  await service.undo(due, repeat, scope);
  const restored = (await service.scan())!;
  expect(restored.items[0]).toEqual(due);
  expect(restored.activity).toEqual(reviewed.activity);
  expect(queue(restored, service.now(), deck).due).toEqual([due]);
  expect(
    [...data.keys()].filter((path) => path.startsWith("Flashcards/Reviews/Undo/")),
  ).toHaveLength(1);
  await expect(service.commit(due, repeat)).rejects.toThrow("changed");

  const replacement = service.prepare(restored, due, "easy", event.sessionId);
  await service.commit(due, replacement);
  expect((await service.scan())!.items[0].reviews.map(({ id }) => id)).toEqual([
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
  await expect(service.card(deck, "a", "b", card)).rejects.toThrow("changed");
  expect(data.get(card.path)).toBe(raw);
  const path = "Flashcards/Cards/moved.md";
  data.delete(card.path);
  data.set(path, raw);
  const latest = (await service.scan())!.items[0];
  await service.card(deck, "a\n---\nb", "yes", latest.card, undefined, {
    hint: "A cue",
    example: "A short example",
    exampleTranslation: "An English note",
  });
  const result = (await service.scan())!.items[0];
  expect(result.card.raw).toContain("custom: [ one, two ]");
  expect(result.card.raw).toContain("tags: legacy scalar");
  expect(result.card.raw).toContain("category: [ old ]");
  expect(result.card.tags).toEqual([]);
  expect(result.card.category).toBeUndefined();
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
it("groups recognizable legacy decks without rewriting them; an explicit move keeps their history", async () => {
  const { service, item, event, deck, lib, data } = await setup();
  await service.commit(item, event);
  const original = lib.decks[0];
  expect(original.language).toBe("es");
  expect(data.get(original.path)).not.toContain("front_language");
  const english = await service.deck("English — Vocabulary");
  await service.card(english, "hello", "hola");
  const other = await service.deck("Engineering");
  const russianTitle = await service.deck("Испанский A2");
  const before = (await service.scan())!;
  expect(before.decks.find((d) => d.id === english)?.language).toBe("en");
  expect(before.decks.find((d) => d.id === other)?.language).toBeUndefined();
  expect(before.decks.find((d) => d.id === russianTitle)?.language).toBe("es");
  await service.moveDeck(original, "en");
  await expect(service.moveDeck(original, "es")).rejects.toThrow("changed");
  const moved = (await service.scan())!;
  expect(moved.decks.find((d) => d.id === deck)?.language).toBe("en");
  expect(moved.items.find(({ card }) => card.id === item.card.id)).toEqual(
    before.items.find(({ card }) => card.id === item.card.id),
  );
});
it("merges eligible topics by study order and rejects a word moved outside the session language", async () => {
  const { service, event, item, advance } = await setup();
  await service.commit(item, event);
  const travel = await service.deck("Travel", "es");
  const english = await service.deck("Phrases", "en");
  await service.card(travel, "tren", "train");
  await service.card(travel, "vuelo", "flight");
  await service.card(english, "station", "estación");
  const before = (await service.scan())!;
  const topic = before.decks.find((deck) => deck.id === travel)!;
  await service.setDeckLimits(topic, { newPerDay: 1 });
  const lib = (await service.scan())!;
  const scope = { language: "es" };
  const at = advance(60000);
  const study = scopedQueue(lib, at, scope);
  expect(study.all.map(({ card }) => card.front)).toEqual(["¿Qué?\nñ", "tren"]);
  expect(studyItems(study, "scheduled").map(({ card }) => card.front)).toEqual(["¿Qué?\nñ"]);
  expect(studyItems(study, "new").map(({ card }) => card.front)).toEqual(["tren"]);
  const many = { ...study, fresh: Array(206).fill(study.fresh[0]) };
  expect(initialWords(many, defaultSessionOptions)).toHaveLength(25);
  expect(initialWords(many, defaultSessionOptions)[0]).toBe(study.due[0]);
  expect(initialWords(many, { ...defaultSessionOptions, size: "All" })).toHaveLength(207);
  expect(scopedQueue(lib, at, { deckId: travel }).all).toEqual(study.fresh);
  const next = study.fresh[0];
  const answer = service.prepare(lib, next, "easy", service.id());
  await expect(service.commit(next, answer, scope, "scheduled")).rejects.toThrow("changed");
  await service.moveDeck(lib.study.get(travel)!.deck, "en");
  await expect(service.commit(next, answer, scope)).rejects.toThrow("changed");
});
it("keeps decks available when two synced language notes claim the same code", async () => {
  const { service, data } = await setup();
  await service.addLanguage("fr");
  const plan = languageDeletion((await service.scan())!, "fr")!;
  const original = plan.note!;
  const id = service.id();
  data.set(`Flashcards/Languages/${id}.md`, original.raw.replace(original.id, id));
  const loaded = (await service.scan())!;
  expect(loaded.languageConflicts.has("fr")).toBe(true);
  expect(loaded.languages.has("fr")).toBe(false);
  expect(loaded.items).toHaveLength(1);
  await expect(service.addLanguage("fr")).rejects.toThrow("duplicate");
  await expect(service.deleteLanguage(plan)).rejects.toThrow("duplicate");
});
it("adds a catalog language once without seeding topics or accepting custom codes", async () => {
  const { service, lib } = await setup();
  await expect(service.addLanguage("xyz")).rejects.toThrow("invalid");
  await expect(service.addLanguage("ja")).rejects.toThrow("invalid");
  await expect(service.addLanguage("es")).rejects.toThrow("duplicate");
  const added = service.addLanguage("fr");
  await expect(service.addLanguage("fr")).rejects.toThrow("busy");
  await added;
  await expect(service.addLanguage("fr")).rejects.toThrow("duplicate");
  const reloaded = (await service.scan())!;
  expect([...reloaded.languages.keys()]).toEqual(["fr"]);
  expect(reloaded.languages.get("fr")?.name).toBe("French");
  expect(reloaded.decks).toEqual(lib.decks);
  expect(reloaded.items).toEqual(lib.items);
});
it("deletes only the confirmed language and its words, including archived topics", async () => {
  const { service, item, event, data } = await setup();
  await service.commit(item, event);
  await service.addLanguage("fr");
  const original = languageDeletion((await service.scan())!, "fr")!;
  const frenchDeck = await service.deck("French verbs", "fr");
  await service.card(frenchDeck, "bonjour", "hello");
  await expect(service.deleteLanguage(original)).rejects.toThrow("changed");
  const path = `Flashcards/Decks/${frenchDeck}.md`;
  data.set(path, data.get(path)!.replace("archived: false", "archived: true"));
  const expected = new Map(data);
  const current = languageDeletion((await service.scan())!, "fr")!;
  expect(current.topics).toHaveLength(1);
  expect(current.words).toHaveLength(1);
  for (const { path } of [...current.topics, ...current.words, current.note!])
    expected.delete(path);
  await service.deleteLanguage(current);
  expect(
    new Map([...data].filter(([path]) => !path.startsWith("Flashcards/DeletedWords/"))),
  ).toEqual(expected);
});
it("removes a built-in workspace until it is re-added, preserving study history", async () => {
  const { service, item, event } = await setup();
  await service.commit(item, event);
  await service.deleteLanguage(languageDeletion((await service.scan())!, "es")!);
  const removed = (await service.scan())!;
  expect(removed.profile.hiddenLanguages.has("es")).toBe(true);
  expect(removed.decks).toHaveLength(0);
  expect(removed.items).toHaveLength(0);
  expect(removed.warnings).toBe(0);
  expect(removed.activity).toEqual([expect.objectContaining({ language: "es" })]);
  await service.addLanguage("es");
  const readded = (await service.scan())!;
  expect(readded.profile.hiddenLanguages.has("es")).toBe(false);
  expect(readded.decks).toHaveLength(0);
});
it("persists study defaults without invalidating reviews and keeps topic overrides", async () => {
  const { service, item, event, lib, deck, advance } = await setup();
  await service.commit(item, event);
  await service.card(deck, "hola", "hello");
  const at = advance(60_000);
  await service.setStudyDefaults(lib.profile, { newPerDay: 0, reviewPerDay: 0 });
  const updated = (await service.scan())!;
  expect(updated.profile.fingerprint).toBe(lib.profile.fingerprint);
  expect(updated.activity).toHaveLength(1);
  expect(queue(updated, at, deck).all).toHaveLength(0);
  await expect(service.setStudyDefaults(lib.profile, { newPerDay: 5 })).rejects.toThrow("changed");
  await service.setDeckLimits(updated.decks[0], { newPerDay: 2, reviewPerDay: 1 });
  const overridden = (await service.scan())!;
  expect(queue(overridden, at, deck).fresh).toHaveLength(1);
  expect(queue(overridden, at, deck).due).toHaveLength(1);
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
