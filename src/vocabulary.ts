import { markdownPreview } from "./card-markdown";
import type { Item } from "./library";
import { FsrsState } from "./scheduler";

export const vocabularyPageSize = 50;
export const learningStates = [
  FsrsState.New,
  FsrsState.Learning,
  FsrsState.Review,
  FsrsState.Relearning,
] as const;
export const dueStatuses = ["unscheduled", "due", "scheduled"] as const;
export const vocabularySorts = ["default", "front", "back", "created", "last", "due"] as const;

export type VocabularyFilters = {
  learning: number[];
  due: string;
  category: string;
  tag: string;
};

export const emptyFilters: VocabularyFilters = { learning: [], due: "", category: "", tag: "" };

export const learningState = (item: Item) => item.state?.state ?? FsrsState.New;
export const dueStatus = (item: Item, now: number) =>
  !item.state ? "unscheduled" : +item.state.dueAt <= now ? "due" : "scheduled";

const normalize = (value: string, locale: string) =>
  value.trim().replace(/\s+/g, " ").normalize("NFC").toLocaleLowerCase(locale);

export function indexVocabulary(items: readonly Item[], locale: string, includeMetadata = true) {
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
      ...(includeMetadata ? [card.category ?? "", ...card.tags] : []),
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
  now: number,
) {
  const term = normalize(query, locale);
  return rows.filter(
    ({ item, search }) =>
      (!term || search.some((text) => text.includes(term))) &&
      (!filters.learning.length || filters.learning.includes(learningState(item))) &&
      (!filters.due || dueStatus(item, now) === filters.due) &&
      (!filters.category || item.card.category === filters.category) &&
      (!filters.tag || item.card.tags.includes(filters.tag)),
  );
}

export function sortVocabulary(rows: VocabularyRow[], sort: string, collator: Intl.Collator) {
  if (sort === "default") return rows;
  const field = sort.split("-")[0];
  const direction = sort.endsWith("-desc") ? -1 : 1;
  const timestamp = ({ item }: VocabularyRow) =>
    field === "created"
      ? item.card.created
      : field === "last"
        ? item.reviews.at(-1)?.ratedAt
        : item.state?.dueAt.toISOString();
  return [...rows].sort((a, b) => {
    const tie = a.item.card.id.localeCompare(b.item.card.id);
    if (field === "front" || field === "back")
      return direction * collator.compare(a[field], b[field]) || tie;
    const left = timestamp(a),
      right = timestamp(b);
    if (!left || !right) return Number(!left) - Number(!right) || tie;
    return direction * left.localeCompare(right) || tie;
  });
}
