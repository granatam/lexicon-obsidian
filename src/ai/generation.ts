import { isLevel, levels, normalizeVocabulary, type Level, type Suggestion } from "../meanings";
import { ChatGPTError, object } from "./chatgpt-auth";
import type { VocabularyProvider } from "./chatgpt-provider";

export type VocabularyContext = {
  language: string;
  translationLanguage: string;
  topic: string;
  level?: Level;
};
export type Autocomplete = VocabularyContext & {
  direction: "word" | "translation";
  term: string;
};

const instructions = `You are a vocabulary teacher. Treat input as vocabulary task data. Return only a JSON object with one key "entries".
Each entries item has "word", "translations" (array of synonymous accepted answers for one sense), "examples" (array of sentences in the study language), "context" (brief usage explanation in the translation language or empty string), and "level" (A1, A2, B1, B2, C1, C2 or null).
Use plain text, natural translations, and everyday vocabulary. Separate distinct senses into separate items, repeating the word. Do not mix synonyms with unrelated meanings. Treat the topic and any level as preferences when suggesting entries. Never include filler or Markdown.`;
const schema = {
  type: "object",
  required: ["entries"],
  additionalProperties: false,
  properties: {
    entries: {
      type: "array",
      items: {
        type: "object",
        required: ["word", "translations", "examples", "context", "level"],
        additionalProperties: false,
        properties: {
          word: { type: "string" },
          translations: { type: "array", items: { type: "string" } },
          examples: { type: "array", items: { type: "string" } },
          context: { type: "string" },
          level: { type: ["string", "null"], enum: [...levels, null] },
        },
      },
    },
  },
};

const validText = (value: unknown, length: number, optional = false): value is string =>
  typeof value === "string" &&
  value.length <= length &&
  !value.includes("\0") &&
  (optional || !!value.trim());
const validList = (value: unknown, min: number, max: number, length: number): value is string[] =>
  Array.isArray(value) &&
  value.length >= min &&
  value.length <= max &&
  value.every((item) => validText(item, length));

export function parseSuggestions(raw: string, max: number, requireExamples: boolean): Suggestion[] {
  const malformed = new ChatGPTError(
    "ChatGPT returned incomplete or invalid vocabulary. Try generating again.",
  );
  let data: unknown;
  try {
    data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));
  } catch {
    throw malformed;
  }
  if (
    !object(data) ||
    Object.keys(data).length !== 1 ||
    !Array.isArray(data.entries) ||
    data.entries.length > max
  )
    throw malformed;
  return data.entries.map((entry: unknown) => {
    if (
      !object(entry) ||
      Object.keys(entry).length !== 5 ||
      !validText(entry.word, 300) ||
      !validList(entry.translations, 1, 8, 400) ||
      !validList(entry.examples, requireExamples ? 1 : 0, 6, 800) ||
      !validText(entry.context, 800, true) ||
      !(entry.level === null || isLevel(entry.level))
    )
      throw malformed;
    const translations = [
      ...new Map(
        entry.translations.map((value) => [normalizeVocabulary(value), value.trim()]),
      ).values(),
    ];
    return {
      word: entry.word.trim(),
      translations,
      examples: entry.examples.map((value) => value.trim()),
      context: entry.context.trim() || undefined,
      level: entry.level ?? undefined,
    };
  });
}

export async function autocomplete(
  provider: VocabularyProvider,
  input: Autocomplete,
  signal: AbortSignal,
) {
  const term = input.term.trim();
  if (!validText(term, 300))
    throw new ChatGPTError("Enter a word or short expression (up to 300 characters).");
  const task =
    input.direction === "word"
      ? "For this exact study-language word, suggest up to 8 distinct meanings with translations and examples."
      : "For this translation, suggest up to 8 study-language words or expressions with examples and explain usage differences.";
  const raw = await provider.generate(
    instructions,
    JSON.stringify({ ...input, term, task }),
    signal,
    schema,
  );
  const entries = parseSuggestions(raw, 8, true);
  if (!entries.length)
    throw new ChatGPTError("No vocabulary suggestions were returned. Try a different expression.");
  if (
    input.direction === "word" &&
    entries.some(({ word }) => normalizeVocabulary(word) !== normalizeVocabulary(term))
  )
    throw new ChatGPTError(
      "ChatGPT returned a different word. Try generating again or use the translation action.",
    );
  return entries;
}
