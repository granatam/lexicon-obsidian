import { check, note, noteByteLimit, type Card } from "./codec";

const header = "# Lexicon cards v1";
const fence = "````";
const appendByteLimit = 512 * 1024;
const packByteLimit = 4 * 1024 * 1024;
const packPath = /^Flashcards\/Cards\/([a-f0-9-]+)\/pack-[1-9]\d*\.md$/;
const encoder = new TextEncoder();
export const byteLength = (raw: string) => encoder.encode(raw).length;
export const isCardPack = (path: string) => packPath.test(path);
export const fileByteLimit = (path: string) => (isCardPack(path) ? packByteLimit : noteByteLimit);

export type CardPack = { path: string; deck: string; raw: string; cards: readonly Card[] };

// Quote would-be closing fences, including already quoted lines, to round-trip
// the whole original note (front matter, body, line endings, and final newline).
const closingLine = /^( {0,3})(\\*)(?=`{4,}[ \t]*\r?$)/gm;
const quotedLine = /^( {0,3})\\(\\*)(?=`{4,}[ \t]*\r?$)/gm;

function cardBlock(raw: string, eol = "\n") {
  return ["", `${fence}markdown`, raw.replace(closingLine, "$1\\$2"), fence, ""].join(eol);
}

export function writeCardPack(path: string, deck: string, cards: readonly Card[]): CardPack {
  const raw = header + "\n" + cards.map((card) => cardBlock(card.raw)).join("");
  check(byteLength(raw) <= packByteLimit);
  return { path, deck, raw, cards };
}

export function readCardPack(path: string, raw: string): CardPack {
  const match = /^# Lexicon cards v1(\r?\n)/.exec(raw);
  check(match);
  const cards: Card[] = [];
  const deck = packPath.exec(path)?.[1];
  check(deck);
  const block = /\r?\n````markdown\r?\n([\s\S]*?)(\r?\n)````\r?\n/y;
  block.lastIndex = match[0].length;
  while (block.lastIndex < raw.length) {
    const entry = block.exec(raw);
    check(entry);
    // When the wrapper uses LF, a CR immediately before the separator can
    // belong to the original note.
    const source = (entry[1] + (match[1] === "\n" && entry[2] === "\r\n" ? "\r" : "")).replace(
      quotedLine,
      "$1$2",
    );
    check(byteLength(source) <= noteByteLimit);
    const card = note(path, source);
    check(card.type === "card" && card.deck === deck);
    cards.push(card);
  }
  return { path, deck, raw, cards };
}

export function appendCard(
  packs: ReadonlyMap<string, CardPack>,
  card: Card,
  current: readonly Card[],
) {
  const block = cardBlock(card.raw);
  for (const pack of packs.values()) {
    if (pack.deck !== card.deck) continue;
    const crlf = pack.raw.startsWith(`${header}\r\n`);
    const raw = pack.raw + (crlf ? cardBlock(card.raw, "\r\n") : block);
    if (byteLength(raw) <= appendByteLimit) {
      return {
        ...pack,
        raw,
        cards: [...pack.cards, { ...card, path: pack.path }],
      };
    }
  }
  const cardPaths = new Set(current.map(({ path }) => path));
  let index = 1;
  const path = () => `Flashcards/Cards/${card.deck}/pack-${index}.md`;
  while (packs.has(path()) || cardPaths.has(path())) index++;
  return writeCardPack(path(), card.deck, [{ ...card, path: path() }]);
}
