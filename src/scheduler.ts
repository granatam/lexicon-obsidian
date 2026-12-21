import { DefaultScheduler, Rating } from "ts-fsrs";
import { FSRS7_DEFAULT_WEIGHTS } from "ts-fsrs/models/fsrs-7";

export { State as FsrsState } from "ts-fsrs";

export const config = {
  version: "FSRS-7" as const,
  weights: [...FSRS7_DEFAULT_WEIGHTS],
  desiredRetention: 0.9,
  enableFuzz: false,
  enableShortTerm: true,
  allowModelOverride: false,
  maximumInterval: 36500,
  learningSteps: ["1m", "10m"] as const,
  relearningSteps: ["10m"] as const,
  graduatingInterval: 1,
};
export const engine = DefaultScheduler(config);
type Scheduler = Awaited<typeof engine>;
export type State = ReturnType<Scheduler["review"]>["card"];
export const ratings = ["again", "hard", "good", "easy"] as const;
export type Grade = (typeof ratings)[number];
const grades = {
  again: Rating.Again,
  hard: Rating.Hard,
  good: Rating.Good,
  easy: Rating.Easy,
} as const;
export function apply(
  fsrs: Scheduler,
  id: string,
  state: State | undefined,
  rating: Grade,
  at: number,
) {
  const now = new Date(at);
  const card = state ?? fsrs.newCard({ now, cardId: id });
  const next = fsrs.review({ card, now, grade: grades[rating] }).card;
  if (!Number.isFinite(+next.dueAt) || +next.dueAt <= at) throw Error("interval");
  return next;
}
