import { describe, expect, it, vi } from "vitest";
import { autocomplete, parseSuggestions } from "../../src/ai/generation";
import { edit, markdown, note, type Card } from "../../src/codec";
import { sameSuggestion } from "../../src/meanings";
import { acceptedAnswers, matchesAnswer, translationPrompt } from "../../src/study-session";

const id = "00000000-0000-4000-8000-000000000001";
const second = "00000000-0000-4000-8000-000000000002";
const path = `Flashcards/Cards/${id}/${second}.md`;
const banco = {
  word: "banco",
  translations: ["bank", "financial institution"],
  examples: ["Voy al banco."],
  context: "Finance",
  level: "A1" as const,
};
const bench = {
  word: "banco",
  translations: ["bench"],
  examples: ["Me senté en el banco."],
  context: "Seat",
  level: "A2" as const,
};

function card(fields: object = {}): Card {
  const parsed = note(
    path,
    markdown({
      pf_type: "flashcard",
      id: second,
      deck_id: id,
      kind: "basic",
      front: "banco",
      back: "**bank**",
      example: banco.examples[0],
      created_at: "2026-02-01T00:00:00.000Z",
      ...fields,
    }),
  );
  if (parsed.type !== "card") throw Error("not a card");
  return parsed;
}

describe("meaning migration and study", () => {
  it("reads legacy data as one stable meaning and preserves Markdown, IDs, and topics", () => {
    const old = card({ translation: "financial institution", custom: "kept" });
    expect(old.structured).toBe(false);
    expect(old.meanings).toEqual([
      {
        id: second,
        translations: ["**bank**", "financial institution"],
        examples: banco.examples,
      },
    ]);
    expect(note(path, old.raw)).toEqual(old);
    const updated = edit(old.raw, old.front, old.back, undefined, [
      ...old.meanings,
      { ...bench, id },
    ]);
    expect(updated).toContain("custom: kept");
    const read = note(path, updated);
    expect(read).toMatchObject({ id: second, deck: id, front: "banco", structured: true });
  });

  it("accepts every valid synonym and sense and matching reverse vocabulary", () => {
    const word = card({
      pf_meanings: [
        { ...banco, id: second },
        { ...bench, id },
      ],
    });
    const forward = acceptedAnswers(word, "forward");
    expect(forward).toEqual(["bank", "financial institution", "bench"]);
    expect(matchesAnswer(" FINANCIAL  institution ", forward)).toBe(true);
    expect(matchesAnswer("BENCH", forward)).toBe(true);
    expect(matchesAnswer("bench.", forward)).toBe(false);
    expect(translationPrompt(word)).toBe("bank");
    const alternative = card({ id, front: "entidad bancaria" });
    const unrelated = card({ id, front: "banquero", back: "banker" });
    const reverse = acceptedAnswers(word, "reverse", [alternative, unrelated]);
    expect(matchesAnswer("Entidad Bancaria", reverse)).toBe(true);
    expect(matchesAnswer("banquero", reverse)).toBe(false);
  });

  it("finds normalized duplicates without conflating different senses or words", () => {
    expect(sameSuggestion(banco, { ...banco, word: " **BANCO** ", translations: ["BANK"] })).toBe(
      true,
    );
    expect(sameSuggestion(banco, bench)).toBe(false);
    expect(sameSuggestion(banco, { ...banco, word: "entidad bancaria" })).toBe(false);
  });
});

describe("bidirectional vocabulary generation", () => {
  const context = {
    topic: "En la ciudad",
    language: "es-ES",
    translationLanguage: "en",
    level: "A2" as const,
  };
  const signal = new AbortController().signal;
  it("requests and validates multiple word meanings", async () => {
    const generate = vi.fn().mockResolvedValue(JSON.stringify({ entries: [banco, bench] }));
    const result = await autocomplete(
      { generate },
      { ...context, direction: "word", term: " banco " },
      signal,
    );
    expect(result).toEqual([banco, bench]);
    expect(JSON.parse(generate.mock.calls[0][1])).toMatchObject({
      ...context,
      term: "banco",
      direction: "word",
    });
    expect(generate.mock.calls[0][2]).toBe(signal);
  });
  it("returns separate foreign words for a reverse request and rejects a different forward word", async () => {
    const generate = vi
      .fn()
      .mockResolvedValue(
        JSON.stringify({ entries: [banco, { ...banco, word: "entidad bancaria" }] }),
      );
    const result = await autocomplete(
      { generate },
      { ...context, direction: "translation", term: "bank" },
      signal,
    );
    expect(result.map(({ word }) => word)).toEqual(["banco", "entidad bancaria"]);
    await expect(
      autocomplete({ generate }, { ...context, direction: "word", term: "banco" }, signal),
    ).rejects.toThrow("different word");
  });
  it.each([
    "{}",
    '{"entries":[',
    JSON.stringify({ entries: [{ word: "banco", translations: ["bank"] }] }),
    JSON.stringify({ entries: [{ ...banco, translations: [] }] }),
    JSON.stringify({ entries: [{ ...banco, examples: [] }] }),
    JSON.stringify({ entries: [{ ...banco, level: "C3" }] }),
  ])("rejects malformed or incomplete output: %.45s", (raw) => {
    expect(() => parseSuggestions(raw, 8, true)).toThrow();
  });
});
