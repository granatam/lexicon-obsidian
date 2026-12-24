import { markdownPreview } from "./card-markdown";
import type { Card } from "./codec";
import type { Item } from "./library";
import { normalizeVocabulary } from "./meanings";

export const vocabularyPageSize = 50;
export const vocabularySorts = ["Default", "Alphabetical", "Recently added"] as const;
export type VocabularySort = (typeof vocabularySorts)[number];
export const vocabularyStatuses = ["All", "New", "To practice", "Introduced"] as const;

export type VocabularyStatus = (typeof vocabularyStatuses)[number];

const normalize = (value: string, locale: string) =>
  value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleLowerCase(locale);

export function indexVocabulary(items: readonly Item[], locale: string) {
  return items.map((item) => {
    const { card } = item;
    const front = markdownPreview(card.front);
    const translations = card.meanings.flatMap((meaning) =>
      meaning.translations.map(markdownPreview),
    );
    const search = [front, ...translations].map((text) => normalize(text, locale));
    return { item, front, primaryTranslation: translations[0], search };
  });
}

export type VocabularyRow = ReturnType<typeof indexVocabulary>[number];

export function vocabularyDetails(card: Card) {
  const primary = normalizeVocabulary(card.meanings[0].translations[0]);
  const isAdditional = (text: string) => normalizeVocabulary(text) !== primary;
  const meanings = card.meanings
    .map((meaning) => ({
      ...meaning,
      translations: meaning.translations.filter(isAdditional),
    }))
    .filter(
      ({ translations, examples, context, level }) =>
        translations.length || examples.length || context || level,
    );
  const { hint } = card;
  // Older cards can repeat the answer in the example translation or note field.
  const exampleTranslation =
    card.exampleTranslation && isAdditional(card.exampleTranslation)
      ? card.exampleTranslation
      : undefined;
  if (meanings.length || exampleTranslation || hint) return { meanings, exampleTranslation, hint };
}

export type VocabularyDetails = NonNullable<ReturnType<typeof vocabularyDetails>>;

export function filterVocabulary(
  rows: readonly VocabularyRow[],
  status: VocabularyStatus,
  due: ReadonlySet<string>,
) {
  return status === "All"
    ? rows
    : rows.filter(
        ({ item }) =>
          (status === "New" && !item.state) ||
          (status === "Introduced" && !!item.state) ||
          (status === "To practice" && due.has(item.card.id)),
      );
}

export function matchVocabulary(rows: readonly VocabularyRow[], query: string, locale: string) {
  const term = normalize(query, locale);
  if (!term) return rows;
  // Keep the selected order within each relevance group, with one result per card.
  const exact: VocabularyRow[] = [],
    prefix: VocabularyRow[] = [],
    partial: VocabularyRow[] = [];
  for (const row of rows) {
    if (row.search.includes(term)) exact.push(row);
    else if (row.search.some((text) => text.startsWith(term))) prefix.push(row);
    else if (row.search.some((text) => text.includes(term))) partial.push(row);
  }
  return exact.concat(prefix, partial);
}

export function sortVocabulary(
  rows: VocabularyRow[],
  sort: VocabularySort,
  collator: Intl.Collator,
) {
  if (sort === "Default") return rows;
  return [...rows].sort((a, b) =>
    sort === "Alphabetical"
      ? collator.compare(a.front, b.front)
      : b.item.card.created.localeCompare(a.item.card.created),
  );
}
