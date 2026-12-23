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
    const back = card.structured
      ? card.meanings
          .map((meaning) => meaning.translations.map(markdownPreview).join(", "))
          .join(" · ")
      : markdownPreview(card.translation ?? card.back);
    const search = [
      front,
      back,
      ...card.meanings.flatMap(({ translations }) => translations.map(markdownPreview)),
      ...(card.translation ? [markdownPreview(card.back)] : []),
      ...(card.definition ? [markdownPreview(card.definition)] : []),
    ].map((text) => normalize(text, locale));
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
  return rows.filter(
    ({ item, search }) =>
      (!term || search.some((text) => text.includes(term))) &&
      (!filters.topic || item.card.deck === filters.topic) &&
      (filters.status === "All" ||
        (filters.status === "New" && !item.state) ||
        (filters.status === "Introduced" && !!item.state) ||
        (filters.status === "To practice" && due.has(item.card.id))),
  );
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
