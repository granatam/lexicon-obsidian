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

## Development

Use `npm run dev` to rebuild on changes. Run `npm test` for unit tests and `npm run test:integration` for integration tests.
