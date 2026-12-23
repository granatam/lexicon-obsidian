import { markdownPreview } from "./card-markdown";
import type { Item } from "./library";

export const vocabularyPageSize = 50;
export const vocabularySorts = ["Default", "Alphabetical", "Recently added"] as const;
export type VocabularySort = (typeof vocabularySorts)[number];
export const vocabularyStatuses = ["All", "New", "To practice", "Introduced"] as const;

export type VocabularyFilters = {
  status: (typeof vocabularyStatuses)[number];
  topic: string;
};

export const emptyFilters: VocabularyFilters = { status: "All", topic: "" };

const normalize = (value: string, locale: string) =>
  value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleLowerCase(locale);

export function indexVocabulary(items: readonly Item[], locale: string) {
  return items.map((item) => {
    const { card } = item;
    const front = markdownPreview(card.front);
    const meanings = card.meanings.map(({ translations }) => translations.map(markdownPreview));
    const back = meanings.map((translations) => translations.join(", ")).join(" · ");
    const search = [front, ...meanings.flat()].map((text) => normalize(text, locale));
    return { item, front, back, search };
  });
}

type VocabularyRow = ReturnType<typeof indexVocabulary>[number];

export function matchVocabulary(
  rows: readonly VocabularyRow[],
  query: string,
  filters: VocabularyFilters,
  locale: string,
  due: ReadonlySet<string>,
) {
  const term = normalize(query, locale);
  const filtered = rows.filter(
    ({ item }) =>
      (!filters.topic || item.card.deck === filters.topic) &&
      (filters.status === "All" ||
        (filters.status === "New" && !item.state) ||
        (filters.status === "Introduced" && !!item.state) ||
        (filters.status === "To practice" && due.has(item.card.id))),
  );
  if (!term) return filtered;
  // Keep the selected order within each relevance group, with one result per card.
  const exact: VocabularyRow[] = [],
    prefix: VocabularyRow[] = [],
    partial: VocabularyRow[] = [];
  for (const row of filtered) {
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
