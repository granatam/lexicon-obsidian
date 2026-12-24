const proficiencySystems = {
  CEFR: { levels: ["A1", "A2", "B1", "B2", "C1", "C2"] },
  HSK: {
    version: "3.0",
    levels: ["HSK 1", "HSK 2", "HSK 3", "HSK 4", "HSK 5", "HSK 6", "HSK 7–9"],
  },
  JLPT: { levels: ["N5", "N4", "N3", "N2", "N1"] },
  TOPIK: { levels: ["TOPIK 1", "TOPIK 2", "TOPIK 3", "TOPIK 4", "TOPIK 5", "TOPIK 6"] },
} as const;

type ProficiencySystem = keyof typeof proficiencySystems;
export type Level = (typeof proficiencySystems)[ProficiencySystem]["levels"][number];
const allLevels: readonly Level[] = Object.values(proficiencySystems).flatMap(
  ({ levels }) => levels,
);
export const isLevel = (value: unknown, levels = allLevels): value is Level =>
  levels.some((level) => level === value);
export const isCefrLevel = (
  value: unknown,
): value is (typeof proficiencySystems.CEFR.levels)[number] =>
  proficiencySystems.CEFR.levels.some((level) => level === value);

// Only entries with an autonym are offered by Add language.
const languageCatalog: readonly [
  code: string,
  name: string,
  flag: string,
  autonym?: string,
  system?: ProficiencySystem,
][] = [
  ["ar", "Arabic", "🇸🇦", "العربية"],
  ["zh", "Chinese", "🇨🇳", "中文", "HSK"],
  ["nl", "Dutch", "🇳🇱"],
  ["en", "English", "🇬🇧", "English"],
  ["fr", "French", "🇫🇷", "Français"],
  ["de", "German", "🇩🇪", "Deutsch"],
  ["hi", "Hindi", "🇮🇳"],
  ["it", "Italian", "🇮🇹", "Italiano"],
  ["ja", "Japanese", "🇯🇵", "日本語", "JLPT"],
  ["ko", "Korean", "🇰🇷", "한국어", "TOPIK"],
  ["pl", "Polish", "🇵🇱"],
  ["pt", "Portuguese", "🇵🇹"],
  ["ru", "Russian", "🇷🇺"],
  ["es", "Spanish", "🇪🇸", "Español"],
  ["sv", "Swedish", "🇸🇪"],
  ["tr", "Turkish", "🇹🇷"],
  ["uk", "Ukrainian", "🇺🇦"],
  ["vi", "Vietnamese", "🇻🇳"],
];

export const translationLanguages = languageCatalog.map(([code, name, flag, autonym, system]) => ({
  code,
  name,
  autonym,
  flag,
  system: system ?? ("CEFR" as const),
}));
export const catalogByCode = new Map(translationLanguages.map((entry) => [entry.code, entry]));

export function proficiencyFor(language: string) {
  const system = catalogByCode.get(language.split("-")[0].toLowerCase())?.system ?? "CEFR";
  const definition = proficiencySystems[system];
  const levels: readonly Level[] = definition.levels;
  return { name: "version" in definition ? `${system} ${definition.version}` : system, levels };
}

export function proficiencyLabel(level: Level) {
  for (const [system, definition] of Object.entries(proficiencySystems)) {
    if (!isLevel(level, definition.levels)) continue;
    const label = level.startsWith(`${system} `) ? level : `${system} ${level}`;
    return "version" in definition ? `${label} (${definition.version})` : label;
  }
  return level;
}

export function searchLanguages(query: string) {
  const search = query.trim().normalize("NFC").toLowerCase();
  return translationLanguages.filter(
    ({ name, autonym }) =>
      autonym && `${name} ${autonym}`.normalize("NFC").toLowerCase().includes(search),
  );
}
