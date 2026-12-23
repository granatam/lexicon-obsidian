import {
  isLevel,
  levels,
  normalizeVocabulary,
  sameSuggestion,
  type Level,
  type Suggestion,
} from "../meanings";
import { ChatGPTError, aiMessage, object } from "./chatgpt-auth";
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
  meaning?: string;
};
export const topicWordPresets = [10, 25, 50, 100] as const;
export const maxTopicCount = 100;
export const maxTopicInstructions = 1000;
const batchSize = 10;

export type TopicOptions = VocabularyContext & {
  level: Level;
  count: number;
  examples: boolean;
  additionalInstructions: string;
};

export type TopicResult = {
  entries: Suggestion[];
  available: number;
  requested: number;
  issue?: string;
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

export const validText = (value: unknown, length: number, optional = false): value is string =>
  typeof value === "string" &&
  value.length <= length &&
  !value.includes("\0") &&
  (optional || !!value.trim());
export const validList = (
  value: unknown,
  min: number,
  max: number,
  length: number,
): value is string[] =>
  Array.isArray(value) &&
  value.length >= min &&
  value.length <= max &&
  value.every((item) => validText(item, length));

export function parseSuggestions(
  raw: string,
  max: number,
  requireExamples: boolean,
  single = false,
): Suggestion[] {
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
      Object.keys(entry).some(
        (k) =>
          !(k in schema.properties.entries.items.properties) &&
          !(single && ["hint", "exampleTranslation"].includes(k)),
      ) ||
      (entry.hint !== undefined && !validText(entry.hint, 800, true)) ||
      (entry.exampleTranslation !== undefined && !validText(entry.exampleTranslation, 800, true)) ||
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
      ...(entry.hint ? { hint: entry.hint.trim() } : {}),
      ...(entry.exampleTranslation ? { exampleTranslation: entry.exampleTranslation.trim() } : {}),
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
  const items = schema.properties.entries.items;
  const singleSchema = {
    ...schema,
    properties: {
      entries: {
        type: "array",
        items: {
          ...items,
          required: [...items.required, "hint", "exampleTranslation"],
          properties: {
            ...items.properties,
            hint: { type: "string" },
            exampleTranslation: { type: "string" },
          },
        },
      },
    },
  };
  const raw = await provider.generate(
    instructions +
      " Include hint (a short clue without the answer) and exampleTranslation (translation of the first example). Prioritize the supplied meaning if present.",
    JSON.stringify({ ...input, term, task }),
    signal,
    singleSchema,
  );
  const entries = parseSuggestions(raw, 8, true, true);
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

export function validTopicOptions(input: TopicOptions) {
  return (
    validText(input.language, 128) &&
    validText(input.translationLanguage, 128) &&
    validText(input.topic, 160) &&
    isLevel(input.level) &&
    Number.isInteger(input.count) &&
    input.count >= 1 &&
    input.count <= maxTopicCount &&
    typeof input.examples === "boolean" &&
    validText(input.additionalInstructions, maxTopicInstructions, true)
  );
}

export async function generateTopic(
  provider: VocabularyProvider,
  input: TopicOptions,
  existing: readonly Suggestion[],
  signal: AbortSignal,
  progress: (available: number) => void,
): Promise<TopicResult> {
  if (!validTopicOptions(input))
    throw new ChatGPTError("Check the translation language, level, and word count.");
  const entries: Suggestion[] = [];
  const available = new Set<string>();
  const seen = new Map<string, Suggestion[]>();
  const library = new Map<string, Suggestion[]>();
  for (const entry of existing) {
    const key = normalizeVocabulary(entry.word);
    const list = library.get(key) ?? [];
    list.push(entry);
    library.set(key, list);
  }
  const { count, examples, ...context } = input;
  let issue: string | undefined;
  // Two extra batches leave room for duplicates or short responses without an open-ended retry loop.
  const limit = Math.ceil(count / batchSize) + 2;
  for (let batch = 0; batch < limit && available.size < count; batch++) {
    signal.throwIfAborted();
    const size = Math.min(batchSize, count - available.size);
    try {
      const request = JSON.stringify({
        ...context,
        count: size,
        examples,
        // Only names returned in this request are sent back; existing vault vocabulary stays local.
        omitWords: [...seen.values()].map(([entry]) => entry.word),
        task: `Suggest ${size} distinct words for this topic and CEFR level. ${
          examples
            ? "Include an example sentence for each meaning."
            : "Use an empty examples array for every entry."
        } Include only additional meanings that are useful for this topic.`,
      });
      const response = await provider.generate(instructions, request, signal, schema);
      signal.throwIfAborted();
      const candidates = parseSuggestions(response, size * 2, examples);
      for (const candidate of candidates) {
        const key = normalizeVocabulary(candidate.word);
        const previous = seen.get(key) ?? [];
        if (previous.some((entry) => sameSuggestion(entry, candidate))) continue;
        const duplicate = library.get(key)?.some((entry) => sameSuggestion(entry, candidate));
        if (!duplicate && available.size >= count && !available.has(key)) continue;
        const entry = {
          ...candidate,
          level: candidate.level ?? input.level,
          examples: examples ? candidate.examples : [],
        };
        previous.push(entry);
        seen.set(key, previous);
        entries.push(entry);
        if (!duplicate) available.add(key);
      }
      progress(available.size);
    } catch (error) {
      signal.throwIfAborted();
      issue = aiMessage(error);
      break;
    }
  }
  if (!issue && available.size < count)
    issue =
      "ChatGPT returned fewer distinct suggestions than requested after excluding existing vocabulary.";
  return { entries, available: available.size, requested: count, issue };
}
