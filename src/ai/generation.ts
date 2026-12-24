import { proficiencyFor, isLevel, type Level } from "../languages";
import {
  exampleLimit,
  translationLimit,
  normalizeVocabulary,
  sameMeaning,
  suggestionIndex,
  uniqueTranslations,
  type Suggestion,
} from "../meanings";
import { ChatGPTError, aiMessage, object } from "./chatgpt-auth";
import type { VocabularyProvider } from "./chatgpt-provider";
import { record, responseList, strings, validList, validText } from "./structured";

export type VocabularyContext = {
  language: string;
  translationLanguage: string;
  topic: string;
  level?: Level;
};
type Autocomplete = VocabularyContext & {
  direction: "word" | "translation";
  term: string;
  meaning?: string;
};
export const topicWordPresets = [10, 25, 50, 100] as const;
export const maxTopicCount = 100;
export const maxTopicInstructions = 1000;
const batchSize = 10;

type TopicOptions = VocabularyContext & {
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
Each entries item has "word", "translations" (array of synonymous accepted answers for one sense), "examples" (array of sentences in the study language), "context" (brief usage explanation in the translation language or empty string), and "level" (an approximate classification of this sense; use an exact value from allowedLevels, or null if uncertain).
Use only the requested proficiency framework. Do not convert between frameworks or assume the target level is the classification of every entry.
Use plain text, natural translations, and everyday vocabulary. Separate distinct senses into separate items, repeating the word. Do not mix synonyms with unrelated meanings. Treat the topic and any level as preferences when suggesting entries. Never include filler or Markdown.`;
const fields = {
  word: { type: "string" },
  translations: strings,
  examples: strings,
  context: { type: "string" },
  level: { type: ["string", "null"] },
};
const draftFields = { ...fields, hint: { type: "string" }, exampleTranslation: { type: "string" } };
function vocabularySchema(levels: readonly Level[], single = false) {
  const properties = {
    ...(single ? draftFields : fields),
    level: { ...fields.level, enum: [...levels, null] },
  };
  return record({ entries: { type: "array", items: record(properties) } });
}

export function parseSuggestions(
  raw: string,
  max: number,
  requireExamples: boolean,
  { single = false, levels }: { single?: boolean; levels?: readonly Level[] } = {},
): Suggestion[] {
  const malformed = new ChatGPTError(
    "ChatGPT returned incomplete or invalid vocabulary. Try generating again.",
  );
  const allowed = single ? draftFields : fields;
  return responseList(raw, "entries", max, malformed).map((entry) => {
    if (
      !object(entry) ||
      Object.keys(entry).some((k) => !Object.hasOwn(allowed, k)) ||
      (entry.hint !== undefined && !validText(entry.hint, 800, true)) ||
      (entry.exampleTranslation !== undefined && !validText(entry.exampleTranslation, 800, true)) ||
      !validText(entry.word, 300) ||
      !validList(entry.translations, 1, translationLimit, 400) ||
      !validList(entry.examples, requireExamples ? 1 : 0, exampleLimit, 800) ||
      !validText(entry.context, 800, true) ||
      !(entry.level === null || isLevel(entry.level, levels))
    )
      throw malformed;
    const translations = uniqueTranslations(entry.translations.map((value) => value.trim()));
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
  signal.throwIfAborted();
  const term = input.term.trim();
  if (!validText(term, 300))
    throw new ChatGPTError("Enter a word or short expression (up to 300 characters).");
  const task =
    input.direction === "word"
      ? "For this exact study-language word, suggest up to 8 distinct meanings with translations and examples."
      : "For this translation, suggest up to 8 study-language words or expressions with examples and explain usage differences.";
  const { name, levels } = proficiencyFor(input.language);
  const { level, ...context } = input;
  const raw = await provider.generate(
    instructions +
      " Include hint (a short clue without the answer) and exampleTranslation (translation of the first example). Prioritize the supplied meaning if present.",
    JSON.stringify({
      ...context,
      level: level && levels.includes(level) ? level : undefined,
      proficiencySystem: name,
      allowedLevels: levels,
      term,
      task,
    }),
    signal,
    vocabularySchema(levels, true),
  );
  signal.throwIfAborted();
  const entries = parseSuggestions(raw, 8, true, { single: true, levels });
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
    (input.level === undefined || proficiencyFor(input.language).levels.includes(input.level)) &&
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
  const duplicateInLibrary = suggestionIndex(existing);
  const { count, examples, ...context } = input;
  const { name, levels } = proficiencyFor(input.language);
  const schema = vocabularySchema(levels);
  let issue: string | undefined;
  // Two extra batches leave room for duplicates or short responses without an open-ended retry loop.
  const limit = Math.ceil(count / batchSize) + 2;
  for (let batch = 0; batch < limit && available.size < count; batch++) {
    signal.throwIfAborted();
    const size = Math.min(batchSize, count - available.size);
    try {
      const request = JSON.stringify({
        ...context,
        proficiencySystem: name,
        allowedLevels: levels,
        count: size,
        examples,
        // Only names returned in this request are sent back; existing vault vocabulary stays local.
        omitWords: [...seen.values()].map(([entry]) => entry.word),
        task: `Suggest ${size} distinct words for this topic. ${
          input.level ? "Use the supplied level as a target." : "Use any proficiency level."
        } ${
          examples
            ? "Include an example sentence for each meaning."
            : "Use an empty examples array for every entry."
        } Include only additional meanings that are useful for this topic.`,
      });
      const response = await provider.generate(instructions, request, signal, schema);
      signal.throwIfAborted();
      const candidates = parseSuggestions(response, size * 2, examples, { levels });
      for (const candidate of candidates) {
        const key = normalizeVocabulary(candidate.word);
        const previous = seen.get(key) ?? [];
        if (previous.some((entry) => sameMeaning(entry, candidate))) continue;
        const duplicate = duplicateInLibrary(candidate);
        if (!duplicate && available.size >= count && !available.has(key)) continue;
        const entry = { ...candidate, examples: examples ? candidate.examples : [] };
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
