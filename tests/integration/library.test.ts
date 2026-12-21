import { it, expect } from "vitest";
import { Service, queue, load, type Store } from "../../src/library";
import { Problem, eventNote } from "../../src/codec";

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
  const { store, service, item, event, advance, data } = await setup();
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
  expect(lib.allowance).toBe(19);
  expect(queue(lib, advance(59999)).all).toHaveLength(0);
  expect(queue(lib, advance(1)).due).toHaveLength(1);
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
    card.raw.replace("pf_schema:", "custom: [one, two]\npf_schema:") + "# Private\n[[Link]]\n";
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
