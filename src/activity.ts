export type ActivityReview = {
  readonly ratedAt: number;
  readonly date: string;
  readonly deckId?: string;
};
export type LanguageActivityReview = ActivityReview & {
  readonly language: string;
  readonly cardId: string;
};

export function cardsStudiedToday(
  reviews: readonly LanguageActivityReview[],
  today: string,
  at: number,
) {
  const cards = new Set<string>();
  for (const review of reviews) {
    if (review.date === today && review.ratedAt <= at) cards.add(review.cardId);
  }
  return cards.size;
}

export function localDay(format: Intl.DateTimeFormat, at: number) {
  const parts = format.formatToParts(at);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return `${year?.padStart(4, "0")}-${month}-${day}`;
}

// These UTC dates represent calendar labels, not the instants at local midnight.
function dateKey(date: Date) {
  return date.toISOString().slice(0, 10);
}

export function activityStart(today: string) {
  // (six months ago, today], clamping the anniversary to month end.
  const date = new Date(today);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() - 5, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()) + 1);
  return dateKey(date);
}

export function dailyReviews(
  reviews: readonly ActivityReview[],
  at: number,
  start?: string,
  deckId?: string,
) {
  const counts = new Map<string, number>();
  for (const review of reviews) {
    if (
      review.ratedAt > at ||
      (start !== undefined && review.date < start) ||
      (deckId !== undefined && review.deckId !== deckId)
    )
      continue;
    counts.set(review.date, (counts.get(review.date) ?? 0) + 1);
  }
  return counts;
}

export function studyActivityCounts(
  reviews: readonly LanguageActivityReview[],
  at: number,
  language?: string,
) {
  const scoped =
    language === undefined ? reviews : reviews.filter((entry) => entry.language === language);
  return dailyReviews(scoped, at);
}

export function offsetDay(date: string, days: number) {
  const day = new Date(date);
  day.setUTCDate(day.getUTCDate() + days);
  return dateKey(day);
}

export function studyStreaks(counts: ReadonlyMap<string, number>, today: string) {
  const activeDays = [...counts.keys()].sort();
  let latest = "";
  let run = 0;
  let longest = 0;
  for (const date of activeDays) {
    if (date > today) break;
    if (!counts.get(date)) continue;
    run = latest === offsetDay(date, -1) ? run + 1 : 1;
    longest = Math.max(longest, run);
    latest = date;
  }
  const current = latest === today || latest === offsetDay(today, -1) ? run : 0;
  return { current, longest };
}

export const activityLevelMaximums = [0, 4, 9, 19, Infinity] as const;

export function activityCalendar(
  start: string,
  today: string,
  counts: ReadonlyMap<string, number>,
) {
  const cursor = new Date(start);
  const end = new Date(today);
  const days = [];
  // Monday is the first row; only dates in the requested interval get cells.
  let slot = (cursor.getUTCDay() + 6) % 7;
  for (; cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1), slot++) {
    const date = dateKey(cursor);
    const count = counts.get(date) ?? 0;
    days.push({
      date,
      count,
      level: activityLevelMaximums.findIndex((maximum) => count <= maximum),
      week: Math.floor(slot / 7) + 1,
      weekday: (slot % 7) + 1,
    });
  }
  return days;
}
