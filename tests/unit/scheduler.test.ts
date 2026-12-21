import { it, expect, vi } from "vitest";
import { engine, apply, ratings } from "../../src/scheduler";
it("freezes first intervals and same-instant replay without entropy or host time", async () => {
  const fsrs = await engine;
  const now = new Date("2026-01-01T00:00:00.000Z");
  const fail = () => {
    throw Error("ambient input");
  };
  vi.spyOn(Date, "now").mockImplementation(fail);
  vi.spyOn(Math, "random").mockImplementation(fail);
  vi.spyOn(crypto, "randomUUID").mockImplementation(fail);
  try {
    const actual = ratings.map((r) => {
      const a = apply(fsrs, "card:f", undefined, r, +now);
      return [a.dueAt.toISOString(), apply(fsrs, "card:f", a, r, +now).dueAt.toISOString()];
    });
    expect(actual).toEqual([
      ["2026-01-01T00:01:00.000Z", "2026-01-01T00:01:00.000Z"],
      ["2026-01-01T00:05:30.000Z", "2026-01-01T00:05:30.000Z"],
      ["2026-01-01T00:10:00.000Z", "2026-01-05T20:10:44.638Z"],
      ["2026-02-23T20:52:05.937Z", "2026-02-24T21:13:28.571Z"],
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});
