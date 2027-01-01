# Lexicon for Obsidian

Lexicon is an Obsidian plugin for learning vocabulary with flashcards.

## Features

- Organize vocabulary by language and topic.
- Study offline with [FSRS](https://github.com/open-spaced-repetition) spaced repetition. Reveal answers or type them during review.
- Store cards and review history as Markdown in your vault’s `Flashcards/` folder.
- On desktop, optionally connect ChatGPT in Lexicon’s settings to generate vocabulary or import it from JPG, PNG, PDF, or TXT files. AI import sends source content to ChatGPT.

## Install

Requires Obsidian 1.8.7 or later. To build the plugin from source, run these commands from the repository root with Node.js 24:

```sh
npm ci
npm run build
```

Copy the `dist/personal-flashcards/` folder into your vault’s `.obsidian/plugins/` directory. Reload Obsidian and enable **Personal Flashcards** under **Settings → Community plugins**.

## Get started

1. Run **Open Lexicon** from the command palette.
2. Add a language, create a topic, and add your first word.
3. Select **Study** to review your cards.

## Card storage and sync

Lexicon stores new words in `Flashcards/Cards/<topic-id>/pack-<number>.md`. There is no fixed number of cards per file: Lexicon starts a new file when the topic's existing files can't fit another card within the 512 KiB target. Edits can grow a file beyond that target, up to 4 MiB. For example, 120 short cards in one topic fit in one card file.

Grouping by topic limits the files devices share when editing different parts of the vocabulary. A single file per language would save more files for very small topics, but unrelated edits across that language could conflict. An edit identifies a card by UUID and checks the shared file before writing, so a change already visible on the device is not silently overwritten. Obsidian Sync can still conflict when two devices change the same file before syncing, even when they edit different cards. Lexicon does not merge conflicting versions of the same pack. It rereads files when the vault reports changes or when Obsidian regains focus. If a pack is malformed or has conflicting copies, Lexicon shows the file that blocked loading. Resolve the file in Obsidian (compare both versions in Sync version history and keep the intended card blocks), then reload Lexicon. An overwrite by the sync provider may require retrieving the other version from its history.

Each card retains its UUID and Markdown content inside a shared file. FSRS state is reconstructed from separate review events keyed by `<card-id>:f`, with undo markers applied as before. Grouping card files does not change review history.

## Development

Use `npm run dev` to rebuild on changes. Run `npm test` for unit tests and `npm run test:integration` for integration tests.
