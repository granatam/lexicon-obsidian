import { text } from "./codec";
import { importLimit } from "./import";

export const csvAccept = ".csv,text/csv";
const csvByteLimit = 1024 * 1024;
export const csvRequirements =
  `Use a UTF-8 CSV up to 1 MiB with two columns: word, translation. ` +
  `A “word,translation” header is optional. Import up to ${importLimit} rows at a time.`;

export function isCsv(file: File) {
  return /\.csv$/i.test(file.name);
}

export async function readCsv(file: File) {
  if (!file.size || file.size > csvByteLimit)
    throw new Error("Choose a non-empty CSV file up to 1 MiB.");
  const bytes = await file.arrayBuffer();
  let contents: string;
  try {
    contents = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Save the CSV file as UTF-8 and try again.");
  }

  // Match one complete record at a time; quoted cells may contain commas and line breaks.
  const record =
    /(?:"((?:[^"]|"")*)"|([^",\r\n]*)),(?:"((?:[^"]|"")*)"|([^",\r\n]*))(?:\r\n?|\n|$)/y;
  const blank = /[ \t]*(?:\r\n?|\n|$)/y;
  const entries: { word: string; translation: string }[] = [];
  let first = true;
  let offset = 0;
  while (offset < contents.length) {
    blank.lastIndex = offset;
    if (blank.test(contents) && blank.lastIndex > offset) {
      offset = blank.lastIndex;
      continue;
    }
    record.lastIndex = offset;
    const row = record.exec(contents);
    if (!row) throw new Error("Each CSV row must have two comma-separated columns.");
    offset = record.lastIndex;
    const word = (row[1]?.replaceAll('""', '"') ?? row[2]).trim();
    const translation = (row[3]?.replaceAll('""', '"') ?? row[4]).trim();
    const header =
      first && word.toLowerCase() === "word" && translation.toLowerCase() === "translation";
    first = false;
    if (header) continue;
    try {
      text(word, 300);
      text(translation);
    } catch {
      throw new Error(
        "Each CSV row needs a word up to 300 characters and a translation up to 8,000.",
      );
    }
    if (entries.length >= importLimit)
      throw new Error(`Split the CSV into files of at most ${importLimit} vocabulary rows.`);
    entries.push({ word, translation });
  }
  if (!entries.length) throw new Error("The CSV file contains no vocabulary rows.");
  return entries;
}
