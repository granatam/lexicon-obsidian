const proficiencySystems = {
  CEFR: ["A1", "A2", "B1", "B2", "C1", "C2"],
  HSK: ["HSK 1", "HSK 2", "HSK 3", "HSK 4", "HSK 5", "HSK 6", "HSK 7–9"],
  JLPT: ["N5", "N4", "N3", "N2", "N1"],
  TOPIK: ["TOPIK 1", "TOPIK 2", "TOPIK 3", "TOPIK 4", "TOPIK 5", "TOPIK 6"],
} as const;

type ProficiencySystem = keyof typeof proficiencySystems;
export type Level = (typeof proficiencySystems)[ProficiencySystem][number];
const allLevels: readonly Level[] = Object.values(proficiencySystems).flat();
export const isLevel = (value: unknown): value is Level =>
  allLevels.some((level) => level === value);
export const isCefrLevel = (value: unknown): value is (typeof proficiencySystems.CEFR)[number] =>
  proficiencySystems.CEFR.some((level) => level === value);

const languageCatalog: readonly [string, string, string, string, ProficiencySystem?][] = [
  ["ar", "Arabic", "العربية", "🇸🇦"],
  ["zh", "Chinese", "中文", "🇨🇳", "HSK"],
  ["en", "English", "English", "🇬🇧"],
  ["fr", "French", "Français", "🇫🇷"],
  ["de", "German", "Deutsch", "🇩🇪"],
  ["it", "Italian", "Italiano", "🇮🇹"],
  ["ja", "Japanese", "日本語", "🇯🇵", "JLPT"],
  ["ko", "Korean", "한국어", "🇰🇷", "TOPIK"],
  ["es", "Spanish", "Español", "🇪🇸"],
];

const languages = languageCatalog.map(([code, name, autonym, flag, system]) => ({
  code,
  name,
  autonym,
  flag,
  system: system ?? ("CEFR" as const),
}));
export const catalogByCode = new Map(languages.map((entry) => [entry.code, entry]));

export function proficiencyFor(language: string) {
  const system = catalogByCode.get(language.split("-")[0].toLowerCase())?.system ?? "CEFR";
  const levels: readonly Level[] = proficiencySystems[system];
  return { system, levels };
}

export function proficiencyLabel(level: Level) {
  if (isCefrLevel(level)) return `CEFR ${level}`;
  if (proficiencySystems.JLPT.some((choice) => choice === level)) return `JLPT ${level}`;
  return level;
}

export const translationLanguages = [
  ...languages,
  ...[
    ["hi", "Hindi", "🇮🇳"],
    ["nl", "Dutch", "🇳🇱"],
    ["pl", "Polish", "🇵🇱"],
    ["pt", "Portuguese", "🇵🇹"],
    ["ru", "Russian", "🇷🇺"],
    ["sv", "Swedish", "🇸🇪"],
    ["tr", "Turkish", "🇹🇷"],
    ["uk", "Ukrainian", "🇺🇦"],
    ["vi", "Vietnamese", "🇻🇳"],
  ].map(([code, name, flag]) => ({ code, name, flag })),
].sort((a, b) => a.name.localeCompare(b.name, "en"));

export function translationChoice(locale: string) {
  return translationLanguages.find(({ code }) => code === locale.split("-")[0])?.code ?? "en";
}

export function searchLanguages(query: string) {
  const search = query.trim().normalize("NFC").toLowerCase();
  return languages.filter(({ name, autonym }) =>
    `${name} ${autonym}`.normalize("NFC").toLowerCase().includes(search),
  );
}
