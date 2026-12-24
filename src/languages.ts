const languageCatalog = [
  ["ar", "Arabic", "العربية", "🇸🇦"],
  ["zh", "Chinese", "中文", "🇨🇳"],
  ["en", "English", "English", "🇬🇧"],
  ["fr", "French", "Français", "🇫🇷"],
  ["de", "German", "Deutsch", "🇩🇪"],
  ["it", "Italian", "Italiano", "🇮🇹"],
  ["es", "Spanish", "Español", "🇪🇸"],
].map(([code, name, autonym, flag]) => ({ code, name, autonym, flag }));

export const catalogByCode = new Map(languageCatalog.map((entry) => [entry.code, entry]));

export const translationLanguages = [
  ...languageCatalog,
  ...[
    ["hi", "Hindi", "🇮🇳"],
    ["ja", "Japanese", "🇯🇵"],
    ["ko", "Korean", "🇰🇷"],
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

export function searchLanguages(query: string) {
  const search = query.trim().normalize("NFC").toLowerCase();
  return languageCatalog.filter(({ name, autonym }) =>
    `${name} ${autonym}`.normalize("NFC").toLowerCase().includes(search),
  );
}
