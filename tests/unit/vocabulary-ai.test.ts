import { describe, expect, it, vi } from "vitest";
import {
  autocomplete,
  generateTopic,
  parseSuggestions,
  validTopicOptions,
} from "../../src/ai/generation";
import { draftContent, editCard, markdown, note, type Card } from "../../src/codec";
import { proficiencyFor, proficiencyLabel } from "../../src/languages";
import { sameSuggestion } from "../../src/meanings";
import { acceptedAnswers, matchingAnswer, translationPrompt } from "../../src/study-session";
import { indexVocabulary, matchVocabulary } from "../../src/vocabulary";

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
const topicOptions = {
  topic: "Travel",
  language: "es-ES",
  translationLanguage: "en",
  level: "A2" as const,
  count: 25,
  examples: true,
  additionalInstructions: "Prefer European Spanish.",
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

describe("vocabulary search", () => {
  const search = (cards: Card[], query: string, locale = "es") => {
    const rows = indexVocabulary(
      cards.map((card) => ({ card, reviews: [] })),
      locale,
    );
    return matchVocabulary(rows, query, locale);
  };
  it("ranks exact and prefix matches across senses ahead of substrings", () => {
    const cards = [
      card({ front: "park bench" }),
      card({ front: "bench press" }),
      card({
        pf_meanings: [
          { ...banco, id },
          { ...bench, id: second },
        ],
      }),
    ];
    expect(search(cards, " BENCH ").map((row) => row.front)).toEqual([
      "banco",
      "bench press",
      "park bench",
    ]);
    expect(search(cards, "financial   institution").map((row) => row.primaryTranslation)).toEqual([
      "bank",
    ]);
  });
  it("normalizes whitespace and Unicode while respecting language-specific casing", () => {
    expect(
      search([card({ front: "**Café** con leche" })], " cafe\u0301   CON leche "),
    ).toHaveLength(1);
    expect(search([card({ front: "IŞIK" })], "ışık", "tr")).toHaveLength(1);
  });
  it("matches legacy synonyms and excludes metadata", () => {
    const cards = [
      card({ translation: "lender", definition: "finance", tags: ["money"], hint: "river" }),
    ];
    expect(search(cards, "lender").map((row) => row.primaryTranslation)).toEqual(["bank"]);
    for (const q of ["finance", "money", "river", "Voy al"]) expect(search(cards, q)).toEqual([]);
  });
});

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
    const updated = editCard(old.raw, {
      front: old.front,
      back: old.back,
      meanings: [...old.meanings, { ...bench, id }],
    });
    expect(updated).toContain("custom: kept");
    const read = note(path, updated);
    expect(read).toMatchObject({ id: second, deck: id, front: "banco", structured: true });
  });

  it("preserves untouched legacy details but validates changes before writing", () => {
    const hint = "a".repeat(8001);
    const old = card({ hint, definition: "kept" });
    const draft = { front: "  nuevo  ", meanings: old.meanings, hint, exampleTranslation: "" };
    const updated = editCard(old.raw, draftContent(draft, old));
    expect(note(path, updated)).toMatchObject({
      front: draft.front,
      hint,
      structured: false,
      example: old.example,
    });
    expect(updated).toContain("definition: kept");
    expect(() => editCard(old.raw, draftContent({ ...draft, hint: hint + "!" }, old))).toThrow(
      "invalid",
    );
  });

  it("keeps explicit senses when a legacy alternate translation is removed", () => {
    const old = card({ translation: "lender" });
    const draft = {
      front: old.front,
      meanings: [{ id: old.id, translations: ["  bank ", ""], examples: [] }],
      hint: "",
      exampleTranslation: "",
    };
    const saved = note(path, editCard(old.raw, draftContent(draft, old)));
    expect(saved).toMatchObject({
      back: "bank",
      structured: true,
      meanings: [{ id: old.id, translations: ["bank"] }],
    });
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
    expect(matchingAnswer(" FINANCIAL  institution ", forward)).toBe("financial institution");
    expect(matchingAnswer("BENCH", forward)).toBe("bench");
    expect(matchingAnswer("bench.", forward)).toBeUndefined();
    expect(translationPrompt(word)).toBe("bank");
    const alternative = card({ id, front: "entidad bancaria" });
    const unrelated = card({ id, front: "banquero", back: "banker" });
    const reverse = acceptedAnswers(word, "reverse", [alternative, unrelated]);
    expect(matchingAnswer("Entidad Bancaria", reverse)).toBe("entidad bancaria");
    expect(matchingAnswer("banquero", reverse)).toBeUndefined();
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
  it("discards a late autocomplete result and does not send an already cancelled request", async () => {
    const request = new AbortController();
    const generate = vi.fn(async () => {
      request.abort();
      return JSON.stringify({ entries: [banco] });
    });
    const input = { ...context, direction: "word" as const, term: "banco" };
    for (let n = 0; n < 2; n++)
      await expect(autocomplete({ generate }, input, request.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
    expect(generate).toHaveBeenCalledOnce();
  });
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
  it("keeps the first spelling of repeated translations in an AI response", () => {
    const raw = JSON.stringify({
      entries: [{ ...banco, translations: ["bank", "**Bank**", "financial institution"] }],
    });
    expect(parseSuggestions(raw, 8, true)[0].translations).toEqual(banco.translations);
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
    JSON.stringify({ entries: [{ ...banco, constructor: "unexpected" }] }),
  ])("rejects malformed or incomplete output: %.45s", (raw) => {
    expect(() => parseSuggestions(raw, 8, true)).toThrow();
  });
});

describe("proficiency frameworks", () => {
  it.each([
    ["es-ES", "CEFR", ["A1", "A2", "B1", "B2", "C1", "C2"], "CEFR A1", "N5"],
    [
      "zh-Hans-CN",
      "HSK 3.0",
      ["HSK 1", "HSK 2", "HSK 3", "HSK 4", "HSK 5", "HSK 6", "HSK 7–9"],
      "HSK 1 (3.0)",
      "A1",
    ],
    ["ja-JP", "JLPT", ["N5", "N4", "N3", "N2", "N1"], "JLPT N5", "A1"],
    [
      "ko-KR",
      "TOPIK",
      ["TOPIK 1", "TOPIK 2", "TOPIK 3", "TOPIK 4", "TOPIK 5", "TOPIK 6"],
      "TOPIK 1",
      "N5",
    ],
  ] as const)("offers and validates %s levels", (language, name, expected, firstLabel, other) => {
    const { levels } = proficiencyFor(language);
    expect(proficiencyFor(language)).toEqual({ name, levels: expected });
    expect(proficiencyLabel(levels[0])).toBe(firstLabel);
    for (const level of expected)
      expect(validTopicOptions({ ...topicOptions, language, level })).toBe(true);
    expect(validTopicOptions({ ...topicOptions, language, level: other })).toBe(false);
    expect(validTopicOptions({ ...topicOptions, language, level: undefined })).toBe(true);
  });

  it("omits a legacy CEFR target from Japanese autocomplete and rejects CEFR output", async () => {
    const input = {
      ...topicOptions,
      language: "ja-JP",
      direction: "word" as const,
      term: "水",
    };
    const entry = { ...banco, word: "水", translations: ["water"], examples: ["水を飲む。"] };
    const generate = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ entries: [{ ...entry, level: "N5" }] }))
      .mockResolvedValueOnce(JSON.stringify({ entries: [entry] }));
    const signal = new AbortController().signal;
    await expect(autocomplete({ generate }, input, signal)).resolves.toMatchObject([
      { level: "N5" },
    ]);
    const request = JSON.parse(generate.mock.calls[0][1]);
    expect(request).toMatchObject({
      proficiencySystem: "JLPT",
      allowedLevels: ["N5", "N4", "N3", "N2", "N1"],
    });
    expect(request).not.toHaveProperty("level");
    await expect(autocomplete({ generate }, input, signal)).rejects.toThrow("invalid vocabulary");
  });
});

describe("topic vocabulary generation", () => {
  const signal = new AbortController().signal;
  it("keeps the target separate from approximate HSK classifications", async () => {
    const entry = { word: "车", translations: ["car"], examples: [], context: "" };
    const generate = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ entries: [{ ...entry, level: null }] }))
      .mockResolvedValueOnce(JSON.stringify({ entries: [{ ...entry, level: "HSK 1" }] }));
    const input = {
      ...topicOptions,
      count: 1,
      examples: false,
      language: "zh-CN",
      level: "HSK 2" as const,
    };
    const unknown = await generateTopic({ generate }, input, [], signal, () => {});
    expect(JSON.parse(generate.mock.calls[0][1])).toMatchObject({
      proficiencySystem: "HSK 3.0",
      allowedLevels: ["HSK 1", "HSK 2", "HSK 3", "HSK 4", "HSK 5", "HSK 6", "HSK 7–9"],
      level: "HSK 2",
    });
    expect(unknown.entries[0].level).toBeUndefined();
    const classified = await generateTopic({ generate }, input, [], signal, () => {});
    expect(card({ pf_meanings: [{ ...classified.entries[0], id }] }).meanings[0].level).toBe(
      "HSK 1",
    );
  });
  it("uses bounded batches and reports the requested number of distinct words", async () => {
    let word = 0;
    const generate = vi.fn(async (_: string, input: string) => {
      const { count } = JSON.parse(input) as { count: number };
      return JSON.stringify({
        entries: Array.from({ length: count }, () => ({ ...banco, word: `Term ${++word}` })),
      });
    });
    const progress = vi.fn();
    const result = await generateTopic(
      { generate },
      { ...topicOptions, count: 100 },
      [],
      signal,
      progress,
    );
    expect(result).toMatchObject({ available: 100, requested: 100 });
    expect(result.issue).toBeUndefined();
    expect(result.entries).toHaveLength(100);
    expect(generate).toHaveBeenCalledTimes(10);
    expect(progress).toHaveBeenLastCalledWith(100);
    const request = JSON.parse(generate.mock.calls[1][1]);
    expect(request).toMatchObject({
      count: 10,
      level: "A2",
      language: "es-ES",
      topic: "Travel",
      additionalInstructions: topicOptions.additionalInstructions,
    });
    expect(request.omitWords).toContain("Term 1");
  });
  it("keeps a different meaning of an existing word and preserves earlier results on failure", async () => {
    const generate = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ entries: [banco, bench] }))
      .mockRejectedValueOnce(new Error("network failure"));
    const secret = { ...banco, word: "locally stored never sent" };
    const result = await generateTopic(
      { generate },
      { ...topicOptions, count: 2, examples: false },
      [banco, secret],
      signal,
      vi.fn(),
    );
    expect(result).toMatchObject({ available: 1, requested: 2, issue: expect.any(String) });
    expect(result.entries.map(({ translations }) => translations)).toEqual([
      banco.translations,
      bench.translations,
    ]);
    expect(result.entries.every(({ examples }) => !examples.length)).toBe(true);
    expect(generate.mock.calls.every(([, input]) => !input.includes(secret.word))).toBe(true);
  });
  it("reports repeated short batches and validates counts and cancellation", async () => {
    const generate = vi.fn().mockResolvedValue(JSON.stringify({ entries: [banco] }));
    const result = await generateTopic(
      { generate },
      { ...topicOptions, count: 2 },
      [banco],
      signal,
      vi.fn(),
    );
    expect(result).toMatchObject({
      available: 0,
      requested: 2,
      issue: expect.stringMatching(/fewer/),
    });
    expect(result.entries).toHaveLength(1);
    expect(generate).toHaveBeenCalledTimes(3);
    for (const count of [0, 100.5, 101])
      expect(validTopicOptions({ ...topicOptions, count })).toBe(false);
    const controller = new AbortController();
    controller.abort();
    await expect(
      generateTopic({ generate }, topicOptions, [], controller.signal, vi.fn()),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(generate).toHaveBeenCalledTimes(3);
  });
});
