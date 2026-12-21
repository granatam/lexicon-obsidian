import { DefaultScheduler, Rating } from "ts-fsrs";
const fsrs = await DefaultScheduler({ version: "FSRS-7", allowModelOverride: false });
const start = performance.now();
for (let i = 0; i < 2000; i++) {
  const now = new Date("2026-01-01T00:00:00Z");
  let card = fsrs.newCard({ now, cardId: `${i}:f` });
  for (let n = 0; n < 5; n++)
    card = fsrs.review({ card, now: card.dueAt, grade: Rating.Good }).card;
}
console.log(
  `Node scheduler only: 2,000 cards / 10,000 reviews in ${Math.round(performance.now() - start)} ms`,
);
