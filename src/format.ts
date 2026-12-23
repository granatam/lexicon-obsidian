export const number = new Intl.NumberFormat("en");
export const wordCount = (count: number) =>
  `${number.format(count)} ${count === 1 ? "word" : "words"}`;
export function duration(ms: number) {
  const unit = ms < 3600000 ? 60000 : ms < 86400000 ? 3600000 : 86400000;
  return (
    Math.max(1, Math.round(ms / unit)) +
    " " +
    (unit === 60000 ? "min" : unit === 3600000 ? "hr" : "d")
  );
}
