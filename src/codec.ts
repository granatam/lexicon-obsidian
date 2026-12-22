import { parseDocument, stringify } from "yaml";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { config, ratings, type Grade } from "./scheduler";
import type { PromptDirection, StudyPresentation } from "./study-session";
import { isLevel, meaningLimit, normalizeVocabulary, type Meaning } from "./meanings";

export class Problem extends Error {
  constructor(
    public code: "invalid" | "changed" | "busy" | "missing" | "duplicate",
    public path = "",
  ) {
    super(code);
  }
}
export function check(value: unknown): asserts value {
  if (!value) throw new Problem("invalid");
}
export function uuid(value: unknown) {
  check(
    typeof value === "string" &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value),
  );
  return value;
}
export function text(value: unknown, max = 8000) {
  check(typeof value === "string" && value.trim() && value.length <= max && !value.includes("\0"));
  return value;
}
function instant(value: unknown) {
  check(
    typeof value === "string" && value.length === 24 && new Date(value).toISOString() === value,
  );
  return value;
}
function record(obj: unknown): asserts obj is Record<string, unknown> {
  check(obj && typeof obj === "object" && !Array.isArray(obj));
  for (const key of Object.keys(obj))
    check(!["__proto__", "constructor", "prototype"].includes(key));
}
export function markdown(fields: object) {
  return `---\n${stringify({ pf_schema: 1, ...fields }, { lineWidth: 0 })}---\n`;
}
function parse(raw: string) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  check(m);
  const doc = parseDocument(m[1], { stringKeys: true });
  check(!doc.errors.length && !doc.warnings.length);
  const fields: unknown = doc.toJS({ maxAliasCount: 0 });
  record(fields);
  check(fields.pf_schema === 1);
  return { doc, fields, body: raw.slice(m[0].length) };
}
export type CardDetails = { hint: string; example: string; exampleTranslation: string };

export function readMeanings(value: unknown): Meaning[] {
  check(Array.isArray(value) && value.length > 0 && value.length <= meaningLimit);
  const ids = new Set<string>();
  return value.map((entry: unknown) => {
    record(entry);
    const id = uuid(entry.id);
    check(!ids.has(id));
    ids.add(id);
    const { translations, examples, context, level } = entry;
    check(Array.isArray(translations) && translations.length > 0 && translations.length <= 8);
    check(Array.isArray(examples) && examples.length <= 6);
    const accepted = translations.map((item) => text(item));
    check(new Set(accepted.map(normalizeVocabulary)).size === accepted.length);
    check(level === undefined || isLevel(level));
    return {
      id,
      translations: accepted,
      examples: examples.map((item) => text(item)),
      ...(context === undefined ? {} : { context: text(context) }),
      ...(level === undefined ? {} : { level }),
    };
  });
}

export function cardDetailFields(details: CardDetails) {
  return {
    hint: details.hint.trim() ? details.hint : undefined,
    example: details.example.trim() ? details.example : undefined,
    example_translation: details.exampleTranslation.trim() ? details.exampleTranslation : undefined,
  };
}

export function edit(
  raw: string,
  front: string,
  back: string,
  details?: CardDetails,
  meanings?: Meaning[],
) {
  const { doc, fields, body } = parse(raw);
  doc.set("front", text(front));
  doc.set("back", text(back));
  if (meanings) doc.set("pf_meanings", readMeanings(meanings));
  if (details) {
    for (const [key, value] of Object.entries(cardDetailFields(details))) {
      if (value === fields[key]) continue;
      if (value !== undefined) doc.set(key, text(value));
      else if (typeof fields[key] === "string" && fields[key].trim()) doc.delete(key);
    }
  }
  const next = `---\n${doc.toString({ lineWidth: 0 })}---\n${body}`;
  const parsed = parse(next);
  check(parsed.fields.front === front && parsed.fields.back === back && parsed.body === body);
  return next;
}
export type DeckLimits = { newPerDay?: number; reviewPerDay?: number };
function dailyLimit(value: unknown) {
  if (value === undefined) return undefined;
  check(typeof value === "number" && Number.isSafeInteger(value) && value >= 0);
  return value;
}
export function editDeckLimits(raw: string, limits: DeckLimits) {
  const { doc, fields, body } = parse(raw);
  check(fields.pf_type === "deck");
  for (const [key, value] of [
    ["new_per_day", dailyLimit(limits.newPerDay)],
    ["review_per_day", dailyLimit(limits.reviewPerDay)],
  ] as const) {
    if (value === undefined) doc.delete(key);
    else doc.set(key, value);
  }
  return `---\n${doc.toString({ lineWidth: 0 })}---\n${body}`;
}
export function languageCode(value: unknown) {
  if (typeof value !== "string" || value.length > 128) return undefined;
  try {
    return new Intl.Locale(value.trim()).language;
  } catch {
    return undefined;
  }
}
export function languageTag(value: unknown) {
  if (typeof value !== "string" || value.length > 128) return undefined;
  try {
    return new Intl.Locale(value.trim()).baseName;
  } catch {
    return undefined;
  }
}
const legacyLanguageNames = new Map([
  ["english", "en"],
  ["inglés", "en"],
  ["ingles", "en"],
  ["английский", "en"],
  ["spanish", "es"],
  ["español", "es"],
  ["espanol", "es"],
  ["castellano", "es"],
  ["испанский", "es"],
]);
function deckLanguage(name: string, frontLanguage: unknown) {
  if (typeof frontLanguage === "string" && frontLanguage.trim()) {
    const code = languageCode(frontLanguage);
    return code === "und" ? undefined : code;
  }
  // Old deck notes had no language field. Only infer from a recognizable title prefix.
  const firstWord = name
    .trim()
    .normalize("NFC")
    .toLowerCase()
    .split(/[^\p{L}]+/u, 1)[0];
  return legacyLanguageNames.get(firstWord);
}
export function renameNote(raw: string, name: string, deck: Deck) {
  const { doc, fields, body } = parse(raw);
  doc.set("name", text(name.trim(), 160));
  if (!languageTag(fields.front_language)) doc.set("front_language", deck.language ?? "und");
  return `---\n${doc.toString({ lineWidth: 0 })}---\n${body}`;
}
export function editDeckLanguage(raw: string, code: string) {
  const { doc, fields, body } = parse(raw);
  check(fields.pf_type === "deck" && languageCode(code) === code);
  doc.set("front_language", code);
  return `---\n${doc.toString({ lineWidth: 0 })}---\n${body}`;
}
const schedulerProfile = "pf-fsrs-v1";
const profilePreferenceFields = ["study_new_per_day", "study_review_per_day", "hidden_languages"];

export function editProfilePreferences(
  raw: string,
  preferences: { limits?: DeckLimits; hiddenLanguages?: readonly string[] },
) {
  const { doc, body } = parse(raw);
  if (preferences.limits) {
    const { newPerDay, reviewPerDay } = preferences.limits;
    for (const [key, value] of [
      ["study_new_per_day", dailyLimit(newPerDay)],
      ["study_review_per_day", dailyLimit(reviewPerDay)],
    ] as const) {
      if (value === undefined) doc.delete(key);
      else doc.set(key, value);
    }
  }
  if (preferences.hiddenLanguages) doc.set("hidden_languages", preferences.hiddenLanguages);
  return `---\n${doc.toString({ lineWidth: 0 })}---\n${body}`;
}

export function readDeletedWords(raw: string) {
  const { fields } = parse(raw);
  const { language, words } = fields;
  check(
    fields.pf_type === "deleted_words" &&
      typeof language === "string" &&
      (language === "" || languageCode(language) === language),
  );
  check(Array.isArray(words));
  return { language, words: words.map(uuid) };
}

export function profileNote(id: string, timezone: string) {
  new Intl.DateTimeFormat("en", { timeZone: timezone });
  return markdown({
    pf_type: "profile",
    profile_id: uuid(id),
    scheduler_profile: schedulerProfile,
    timezone,
    new_per_day: 20,
    desired_retention: 0.9,
  });
}
export function profile(raw: string) {
  const { fields: f } = parse(raw);
  const id = uuid(f.profile_id),
    timezone = text(f.timezone, 128);
  check(
    f.pf_type === "profile" &&
      Object.keys(f).filter((key) => !profilePreferenceFields.includes(key)).length === 7 &&
      f.scheduler_profile === schedulerProfile &&
      f.new_per_day === 20 &&
      f.desired_retention === 0.9,
  );
  const hiddenLanguages: unknown = f.hidden_languages ?? [];
  check(
    Array.isArray(hiddenLanguages) &&
      hiddenLanguages.every(
        (code): code is string => typeof code === "string" && languageCode(code) === code,
      ),
  );
  // The original zone is part of the immutable review fingerprint. Only
  // calendar grouping follows the device, resolved afresh on each scan.
  const day = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const canonical = JSON.stringify([
    1,
    id,
    schedulerProfile,
    timezone,
    20,
    0.9,
    "ts-fsrs@6.0.1",
    config,
  ]);
  return {
    id,
    timezone,
    day,
    raw,
    newPerDay: dailyLimit(f.study_new_per_day) ?? f.new_per_day,
    reviewPerDay: dailyLimit(f.study_review_per_day),
    hiddenLanguages: new Set<string>(hiddenLanguages),
    fingerprint: bytesToHex(sha256(new TextEncoder().encode(canonical))),
  };
}
export function note(path: string, raw: string) {
  const { fields: f } = parse(raw);
  const id = uuid(f.id);
  check(f.archived === undefined || typeof f.archived === "boolean");
  const archived = f.archived === true;
  if (path.startsWith("Flashcards/Languages/")) {
    const code = languageCode(f.code);
    check(f.pf_type === "language" && code && code === f.code);
    return { type: "language" as const, id, code, name: text(f.name, 160), path, raw };
  }
  if (path.startsWith("Flashcards/Decks/")) {
    check(f.pf_type === "deck");
    const name = text(f.name, 160);
    return {
      type: "deck" as const,
      id,
      name,
      language: deckLanguage(name, f.front_language),
      studyLanguage: languageTag(f.front_language),
      answerLanguage: languageTag(f.back_language),
      level: isLevel(f.cefr_level) ? f.cefr_level : undefined,
      archived,
      path,
      raw,
      limits: {
        newPerDay: dailyLimit(f.new_per_day),
        reviewPerDay: dailyLimit(f.review_per_day),
      },
    };
  }
  check(path.startsWith("Flashcards/Cards/") && f.pf_type === "flashcard" && f.kind === "basic");
  // These optional fields were previously ignored. Only expose values in the documented
  // shapes so older cards with other user-defined values still load and round-trip.
  const optional = (value: unknown) =>
    typeof value === "string" && value.trim() ? value : undefined;
  const tags = Array.isArray(f.tags)
    ? f.tags.filter((tag): tag is string => typeof tag === "string" && !!tag.trim())
    : [];
  const back = text(f.back);
  const translation = optional(f.translation);
  const example = optional(f.example);
  const structured = f.pf_meanings !== undefined;
  const meanings = structured
    ? readMeanings(f.pf_meanings)
    : [
        {
          id,
          translations:
            translation && normalizeVocabulary(translation) !== normalizeVocabulary(back)
              ? [back, translation]
              : [back],
          examples: example ? [example] : [],
        },
      ];
  return {
    type: "card" as const,
    id,
    deck: uuid(f.deck_id),
    front: text(f.front),
    back,
    structured,
    meanings,
    category: optional(f.category),
    tags,
    pronunciation: optional(f.pronunciation),
    // Display explicitly structured user fields without splitting or rewriting back.
    translation,
    definition: optional(f.definition),
    hint: optional(f.hint),
    example,
    exampleTranslation: optional(f.example_translation),
    created: instant(f.created_at),
    archived,
    path,
    raw,
  };
}
export type Card = Extract<ReturnType<typeof note>, { type: "card" }>;
export type Deck = Extract<ReturnType<typeof note>, { type: "deck" }>;
export type Language = Extract<ReturnType<typeof note>, { type: "language" }>;
export type Profile = ReturnType<typeof profile>;
export type ReviewPresentation = { mode: StudyPresentation; direction: PromptDirection };
export function review(
  p: Profile,
  id: string,
  card: string,
  ratedAt: string,
  rating: Grade,
  previousEventId: string | null,
  sessionId: string,
  presentation?: ReviewPresentation,
) {
  const metadata: { studyMode?: StudyPresentation; promptDirection?: PromptDirection } =
    presentation ? { studyMode: presentation.mode, promptDirection: presentation.direction } : {};
  return {
    schema: 1,
    type: "review",
    id: uuid(id),
    profileId: p.id,
    schedulerProfile,
    profileFingerprint: p.fingerprint,
    directionId: uuid(card) + ":f",
    ratedAt: instant(ratedAt),
    rating,
    previousEventId: previousEventId === null ? null : uuid(previousEventId),
    sessionId: uuid(sessionId),
    ...metadata,
  };
}
export type Review = ReturnType<typeof review>;
export function eventNote(event: Review) {
  return "# ReviewEvent\n```json\n" + JSON.stringify(event, null, 2) + "\n```\n";
}
export function readEvent(raw: string, p: Profile) {
  const match = /^# ReviewEvent\r?\n```json\r?\n([\s\S]+?)\r?\n```\s*$/.exec(raw);
  check(match);
  const e: unknown = JSON.parse(match[1]);
  record(e);
  const rating = ratings.find((r) => r === e.rating);
  check(rating && typeof e.directionId === "string" && e.directionId.endsWith(":f"));
  const { studyMode, promptDirection } = e;
  let presentation: ReviewPresentation | undefined;
  if ("studyMode" in e || "promptDirection" in e) {
    check(studyMode === "flashcards" || studyMode === "type");
    check(promptDirection === "forward" || promptDirection === "reverse");
    presentation = { mode: studyMode, direction: promptDirection };
  }
  const normalized = review(
    p,
    uuid(e.id),
    e.directionId.slice(0, -2),
    instant(e.ratedAt),
    rating,
    e.previousEventId === null ? null : uuid(e.previousEventId),
    uuid(e.sessionId),
    presentation,
  );
  check(
    Object.keys(e).length === Object.keys(normalized).length &&
      Object.entries(normalized).every(([k, v]) => e[k] === v),
  );
  return normalized;
}

export function undoNote(p: Profile, eventId: string) {
  const record = { schema: 1, profileFingerprint: p.fingerprint, eventId: uuid(eventId) };
  return "# ReviewUndo\n```json\n" + JSON.stringify(record, null, 2) + "\n```\n";
}

export function readUndo(raw: string, p: Profile) {
  const match = /^# ReviewUndo\r?\n```json\r?\n([\s\S]+?)\r?\n```\s*$/.exec(raw);
  check(match);
  const marker: unknown = JSON.parse(match[1]);
  record(marker);
  check(
    Object.keys(marker).length === 3 &&
      marker.schema === 1 &&
      marker.profileFingerprint === p.fingerprint,
  );
  return uuid(marker.eventId);
}
