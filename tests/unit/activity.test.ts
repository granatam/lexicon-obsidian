import { expect, it } from "vitest";
import {
  activityCalendar,
  activityStart,
  cardsStudiedToday,
  studyActivityCounts,
  localDay,
  currentStreak,
} from "../../src/activity";

const format = (timeZone: string) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

it.each([
  { dates: [], current: 0 },
  { dates: ["2026-03-09"], current: 1 },
  { dates: ["2026-03-09", "2026-03-08", "2026-03-07"], current: 3 },
  { dates: ["2026-03-06", "2026-03-09"], current: 1 },
  { dates: ["2026-03-07", "2026-03-08"], current: 2 },
  { dates: ["2026-03-06", "2026-03-07"], current: 0 },
  { dates: ["2024-02-28", "2024-02-29", "2024-03-01"], today: "2024-03-02", current: 3 },
])("derives the current streak from $dates", ({ dates, current, today = "2026-03-09" }) => {
  const counts = new Map(dates.map((date) => [date, 3]));
  expect(currentStreak(counts, today)).toBe(current);
  expect(currentStreak(new Map([...counts].reverse()), today)).toBe(current);
});

function entriesIn(timeZone: string) {
  const dayFormat = format(timeZone);
  return (iso: string, language = "") => {
    const ratedAt = Date.parse(iso);
    return { cardId: iso, language, ratedAt, date: localDay(dayFormat, ratedAt) };
  };
}

it("keeps yesterday's streak until midnight after a 23-hour local day", () => {
  const dayFormat = format("America/New_York");
  const entry = entriesIn("America/New_York");
  const reviews = [entry("2026-03-08T04:59:59Z"), entry("2026-03-08T05:00:00Z")];
  const streaksAt = (iso: string) => {
    const at = Date.parse(iso);
    return currentStreak(studyActivityCounts(reviews, at), localDay(dayFormat, at));
  };
  expect(streaksAt("2026-03-10T03:59:59Z")).toBe(2);
  expect(streaksAt("2026-03-10T04:00:00Z")).toBe(0);
});

it("uses profile midnight across years and excludes future reviews on today's date", () => {
  const dayFormat = format("Pacific/Kiritimati");
  const entry = entriesIn("Pacific/Kiritimati");
  const reviews = [
    entry("2025-12-31T09:59:59Z"),
    entry("2025-12-31T10:00:00Z"),
    entry("2026-01-01T10:00:01Z"),
  ];
  const at = Date.parse("2026-01-01T10:00:00Z");
  expect(currentStreak(studyActivityCounts(reviews, at), localDay(dayFormat, at))).toBe(2);
});

it("counts each completed rating by local day and filters by current language", () => {
  const entry = entriesIn("America/New_York");
  const reviews = [
    entry("2026-03-08T04:59:59Z", "spanish"), // still the previous local day
    entry("2026-03-08T05:00:00Z", "spanish"),
    entry("2026-03-08T06:59:59Z", "spanish"),
    entry("2026-03-08T07:00:00Z", "english"), // after the spring-forward gap
    entry("2026-03-09T03:59:59Z"), // orphaned review at the end of the 23-hour day
    entry("2026-03-09T04:00:00Z", "english"),
    entry("2026-03-09T04:00:01Z", "english"), // future timestamp on the current day
  ];
  const now = Date.parse("2026-03-09T04:00:00Z");
  expect([...studyActivityCounts(reviews, now)]).toEqual([
    ["2026-03-07", 1],
    ["2026-03-08", 4],
    ["2026-03-09", 1],
  ]);
  expect([...studyActivityCounts(reviews, now, "spanish")]).toEqual([
    ["2026-03-07", 1],
    ["2026-03-08", 2],
  ]);
  expect([...studyActivityCounts(reviews, now, "english")]).toEqual([
    ["2026-03-08", 1],
    ["2026-03-09", 1],
  ]);
  expect(studyActivityCounts(reviews, now, "empty").size).toBe(0);
});

it("counts repeated ratings in both fall-back hours only once and ignores future ratings", () => {
  const formatDay = format("America/New_York");
  const review = (cardId: string, time: string) => {
    const ratedAt = Date.parse(time);
    return { cardId, language: "es", ratedAt, date: localDay(formatDay, ratedAt) };
  };
  const reviews = [
    review("yesterday", "2026-11-01T03:59:59Z"),
    review("expression", "2026-11-01T05:30:00Z"),
    review("expression", "2026-11-01T06:30:00Z"),
    review("later", "2026-11-01T06:30:01Z"),
  ];
  expect(cardsStudiedToday(reviews, "2026-11-01", reviews[2].ratedAt)).toBe(1);
  expect(cardsStudiedToday(reviews, "2026-11-01", reviews[3].ratedAt)).toBe(2);
});

it("handles the repeated fall-back hour and a profile date ahead of UTC", () => {
  const dayFormat = format("America/New_York");
  for (const iso of ["2026-11-01T05:30:00Z", "2026-11-01T06:30:00Z"]) {
    expect(localDay(dayFormat, Date.parse(iso))).toBe("2026-11-01");
  }
  const at = Date.parse("2025-12-31T12:00:00Z");
  expect(localDay(format("Pacific/Kiritimati"), at)).toBe("2026-01-01");
  expect(localDay(format("UTC"), at)).toBe("2025-12-31");
});

it("clamps the rolling six months across leap years and partial weeks", () => {
  const today = "2024-08-31";
  const start = activityStart(today);
  expect(start).toBe("2024-03-01");
  expect(activityStart("2026-03-01")).toBe("2025-09-02");
  const days = activityCalendar(start, today, new Map());
  expect(days).toHaveLength(184);
  expect(days[0]).toEqual({ date: start, count: 0, level: 0, week: 1, weekday: 5 });
  expect(days[3]).toMatchObject({ date: "2024-03-04", week: 2, weekday: 1 });
  expect(days.at(-1)).toMatchObject({ date: today, week: 27, weekday: 6 });
  expect(days.every(({ count, level }) => count === 0 && level === 0)).toBe(true);
});

it("uses fixed intensity cutoffs", () => {
  const counts = [0, 1, 4, 5, 9, 10, 19, 20, 200];
  const entries = new Map(counts.map((count, i) => [`2026-01-0${i + 1}`, count]));
  const days = activityCalendar("2026-01-01", "2026-01-09", entries);
  expect(days.map(({ level }) => level)).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4]);
});
