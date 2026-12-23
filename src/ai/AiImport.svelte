<script lang="ts">
  import { loadPdfJs } from "obsidian";
  import { onDestroy, tick, untrack } from "svelte";
  import type { Deck } from "../codec";
  import type { Library } from "../library";
  import { meaningLimit } from "../meanings";
  import {
    cleanCard,
    completeCard,
    ImportIndex,
    type ConfirmedCard,
    type ImportResult,
  } from "../import";
  import { aiMessage } from "./chatgpt-auth";
  import type { VocabularyProvider } from "./chatgpt-provider";
  import type { Candidate } from "./extraction";
  import { extractFile, sourceAccept, sourceLimits, sourceType } from "./sources";
  import MeaningFields from "./MeaningFields.svelte";
  import NewTopic from "../NewTopic.svelte";

  let {
    provider,
    lib,
    languages,
    languageName,
    initialLanguage,
    initialTopic,
    defaultTranslation,
    createTopic,
    persist,
    open,
    close,
    saving,
    dirty = $bindable(false),
  }: {
    provider: VocabularyProvider;
    lib: Library;
    languages: string[];
    languageName: (code: string) => string;
    initialLanguage: string;
    initialTopic?: Deck;
    defaultTranslation: (topic?: Deck) => string;
    createTopic: (name: string, language: string) => Promise<string | undefined>;
    persist: (
      deck: string,
      language: string,
      cards: ConfirmedCard[],
    ) => Promise<ImportResult | undefined>;
    open: (deck: Deck) => void;
    close: () => void;
    saving: boolean;
    dirty?: boolean;
  } = $props();

  type Row = Candidate & {
    selected: boolean;
    reviewedOverlap: boolean;
    editing: boolean;
    failure?: string;
  };
  const pageSize = 10;
  let language = $state(untrack(() => initialLanguage));
  let topics = $derived(lib.decks.filter((d) => d.language === language));
  let topicId = $state(untrack(() => initialTopic?.id ?? ""));
  let topic = $derived(topics.find((d) => d.id === topicId));
  let translationLanguage = $state(untrack(() => defaultTranslation(initialTopic)));
  let creating = $state(false);
  let name = $state("");
  let suggestMissing = $state(false);
  let file = $state.raw<File>();
  let input = $state<HTMLInputElement>();
  let request = $state.raw<AbortController>();
  let notice = $state("");
  let progress = $state("");
  let total = $state(0);
  let rows = $state<Row[]>([]);
  let page = $state(0);
  let pages = $derived(Math.max(1, Math.ceil(rows.length / pageSize)));
  let current = $derived(Math.min(page, pages - 1));
  let title = $state<HTMLElement>();
  let imported = $state(0);
  let failures = $state<Row[]>([]);
  let finished = $state(false);
  let existing = $derived(new ImportIndex(lib, language));
  let reviewed = $derived.by(() => {
    const batch = new ImportIndex();
    return rows.map((row) => {
      const card = cleanCard(row);
      const libraryMatch = existing.match(card);
      const batchMatch = batch.match(card);
      const exact = libraryMatch === "exact" || batchMatch === "exact";
      const duplicate = !!libraryMatch || !!batchMatch;
      const selected = row.selected && !exact && (!duplicate || row.reviewedOverlap);
      if (selected) batch.add(card);
      return { row, card, duplicate, exact, selected, valid: completeCard(row), libraryMatch };
    });
  });
  let selection = $derived(reviewed.filter((entry) => entry.selected));
  $effect(() => {
    dirty = (creating && !!name.trim()) || (!!total && (!finished || !!failures.length));
  });

  function choose(files: FileList | null) {
    file = undefined;
    notice = "";
    if (files?.length !== 1) {
      notice = "Choose one file at a time.";
      return;
    }
    try {
      sourceType(files[0]);
      file = files[0];
    } catch (error) {
      notice = aiMessage(error);
    }
  }

  function changeTopic(id: string) {
    topicId = id;
    translationLanguage = defaultTranslation(topic);
  }

  async function addTopic() {
    if (saving || !name.trim()) return;
    const id = await createTopic(name, language);
    if (id) {
      creating = false;
      name = "";
      changeTopic(id);
    }
  }

  function selectAll(initial = false) {
    const batch = new ImportIndex();
    for (const row of rows) {
      const card = cleanCard(row);
      row.selected =
        completeCard(row) &&
        !existing.match(card) &&
        !batch.match(card) &&
        (!initial || (!row.uncertain && !row.meanings.some((m) => m.generated)));
      row.reviewedOverlap = false;
      if (row.selected) batch.add(card);
    }
  }

  function cancel() {
    request?.abort();
    request = undefined;
    notice = "Extraction cancelled.";
  }
  onDestroy(() => request?.abort());

  async function focusTitle() {
    await tick();
    title?.focus();
    title?.scrollIntoView({ block: "nearest" });
  }

  async function extract() {
    if (!file || !topic || request) return;
    const controller = new AbortController();
    request = controller;
    notice = "";
    try {
      const cards = await extractFile(
        provider,
        {
          language: topic.studyLanguage ?? language,
          translationLanguage: translationLanguage.trim(),
          suggestMissing,
        },
        file,
        loadPdfJs,
        controller.signal,
        (message) => (progress = message),
      );
      if (controller.signal.aborted) return;
      total = cards.length;
      rows = cards.map((card) => ({
        ...card,
        selected: false,
        reviewedOverlap: false,
        editing: false,
        meanings: card.meanings.map((m) =>
          m.translations.length ? m : { ...m, translations: [""] },
        ),
      }));
      selectAll(true);
      file = undefined;
      void focusTitle();
    } catch (error) {
      if (!controller.signal.aborted) notice = aiMessage(error);
    } finally {
      if (request === controller) request = undefined;
    }
  }

  async function confirm() {
    if (saving || !topic || !selection.length || selection.some((item) => !item.valid)) return;
    const chosen = selection;
    const result = await persist(
      topic.id,
      language,
      chosen.map(({ card, row }) => ({
        ...card,
        reviewedOverlap: row.reviewedOverlap,
      })),
    );
    if (!result) return;
    imported += result.added;
    failures = result.failures.map(({ index, message }) => {
      const row = chosen[index].row;
      row.failure = message;
      return row;
    });
    finished = true;
    await focusTitle();
  }
</script>

<div class="meaning-fields ai-import">
  {#if finished}
    <h3 tabindex="-1" bind:this={title}>Import complete</h3>
    <p role="status">
      {imported} imported · {total - imported - failures.length} skipped · {failures.length} failed
    </p>
    {#if failures.length}
      <ul>
        {#each failures as row}<li>{row.word}: {row.failure}</li>{/each}
      </ul>
      <button
        onclick={() => {
          rows = failures;
          finished = false;
          page = 0;
          void focusTitle();
        }}
      >
        Review failed cards
      </button>
    {/if}
    <div class="actions">
      <button onclick={close}>Close</button>
      <button class="primary" disabled={!topic} onclick={() => topic && open(topic)}>
        Open destination topic
      </button>
    </div>
  {:else if total}
    <h3 class="ai-review-title" tabindex="-1" bind:this={title}>Review extracted cards</h3>
    <p>{languageName(language)} · {topic?.name ?? "Topic unavailable"}</p>
    {#if !topic}<p class="problem" role="alert">
        This topic was moved or deleted. Restore it before importing.
      </p>{/if}
    <p role="status">{total} extracted · {selection.length} selected</p>
    <p class="caption">
      Check spelling and translations. Select all skips duplicates and incomplete cards. Select a
      possible duplicate individually to keep a distinct meaning.
    </p>
    <div class="actions">
      <button disabled={saving} onclick={() => selectAll()}>Select all</button>
      <button disabled={saving} onclick={() => rows.forEach((row) => (row.selected = false))}>
        Deselect all
      </button>
    </div>
    <ul class="suggestion-list">
      {#each reviewed.slice(current * pageSize, (current + 1) * pageSize) as { row, exact, duplicate, valid, selected, libraryMatch } (row)}
        <li
          class="meaning-fields"
          oninput={(event) => {
            if (event.target instanceof HTMLInputElement && event.target.type === "checkbox")
              return;
            row.reviewedOverlap = false;
          }}
        >
          <label class="delete-confirmation">
            <input
              type="checkbox"
              checked={selected}
              disabled={saving || exact}
              onchange={(e) => {
                row.selected = e.currentTarget.checked;
                row.reviewedOverlap = duplicate && row.selected;
              }}
            />
            <strong>{row.word || "Missing word"}</strong>
            {#if row.page}<small>Page {row.page}</small>{/if}
          </label>
          {#if duplicate}
            <small class="import-warning">
              {exact ? "Duplicate" : "Possible duplicate"} · {libraryMatch
                ? "In vocabulary"
                : "In this import"}{exact ? " · Edit to distinguish" : ""}
            </small>
          {/if}
          {#if row.uncertain}<small class="import-warning">Uncertain recognition</small>{/if}
          {#if !valid}<small class="import-warning">
              Enter a word and a translation for each meaning. Remove repeated synonyms.
            </small>{/if}
          {#if row.failure}<small class="problem">{row.failure}</small>{/if}
          {#if row.editing}
            <label class="field">
              Word or phrase
              <input maxlength="300" disabled={saving} bind:value={row.word} />
            </label>
          {/if}
          {#each row.meanings as meaning, i (meaning)}
            <div class="meaning-summary">
              {#if row.meanings.length > 1}<strong>Meaning {i + 1}</strong>{/if}
              {#if meaning.generated}<small class="import-warning">
                  AI-generated translation
                </small>{/if}
              {#if row.editing}
                <MeaningFields bind:meaning={row.meanings[i]} disabled={saving} />
                {#if row.meanings.length > 1}
                  <button disabled={saving} onclick={() => row.meanings.splice(i, 1)}>
                    Remove meaning
                  </button>
                {/if}
              {:else}
                <p>{meaning.translations.join(", ") || "Missing translation"}</p>
                {#each meaning.examples as example}<p class="caption">{example}</p>{/each}
                {#if meaning.context}<p class="caption">{meaning.context}</p>{/if}
              {/if}
            </div>
          {/each}
          <div class="actions">
            {#if row.editing}
              <button
                disabled={saving || row.meanings.length >= meaningLimit}
                onclick={() =>
                  row.meanings.push({ translations: [""], examples: [], generated: false })}
              >
                Add meaning
              </button>
            {/if}
            <button
              disabled={saving}
              aria-expanded={row.editing}
              onclick={() => (row.editing = !row.editing)}
            >
              {row.editing ? "Done editing" : "Edit card"}
            </button>
            <button
              disabled={saving}
              class="quiet"
              onclick={() => {
                rows.splice(rows.indexOf(row), 1);
                page = current;
              }}
            >
              Remove card
            </button>
          </div>
        </li>
      {/each}
    </ul>
    {#if pages > 1}
      <div class="toolbar">
        <button
          disabled={saving || !current}
          onclick={() => {
            page = current - 1;
            void focusTitle();
          }}
        >
          Previous
        </button>
        <span>{current + 1} of {pages}</span>
        <button
          disabled={saving || current + 1 === pages}
          onclick={() => {
            page = current + 1;
            void focusTitle();
          }}
        >
          Next
        </button>
      </div>
    {/if}
    <div class="actions editor-footer">
      <button disabled={saving} onclick={close}>Cancel</button>
      <button
        class="primary"
        disabled={saving || !topic || !selection.length || selection.some((entry) => !entry.valid)}
        onclick={confirm}
      >
        {saving ? "Importing…" : `Import ${selection.length} selected`}
      </button>
    </div>
  {:else if request}
    <p role="status">{progress}</p>
    <button onclick={cancel}>Cancel extraction</button>
  {:else if creating}
    <h3>New topic</h3>
    <NewTopic
      bind:name
      language={languageName(language)}
      {saving}
      cancel={() => (creating = false)}
      create={addTopic}
    />
  {:else}
    <p>Turn vocabulary lists, photos and notes into cards you can edit before saving.</p>
    <input
      hidden
      type="file"
      accept={sourceAccept}
      bind:this={input}
      onchange={(e) => {
        choose(e.currentTarget.files);
        e.currentTarget.value = "";
      }}
    />
    <button
      class="import-source"
      data-dialog-focus
      onclick={() => input?.click()}
      ondragover={(e) => e.preventDefault()}
      ondrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        choose(e.dataTransfer?.files ?? null);
      }}
    >
      {file ? "Choose another file" : "Choose a file or drop it here"}
    </button>
    <small>{sourceLimits}</small>
    {#if file}<p>{file.name} · {Math.ceil(file.size / 1024)} KiB</p>{/if}
    <label class="field">
      Target language
      <select
        value={language}
        onchange={(e) => {
          language = e.currentTarget.value;
          changeTopic("");
        }}
      >
        {#each languages as code}<option value={code}>{languageName(code)}</option>{/each}
      </select>
    </label>
    <label class="field">
      Target topic
      <select value={topicId} onchange={(e) => changeTopic(e.currentTarget.value)}>
        <option value="">Choose a topic</option>
        {#each topics as deck}<option value={deck.id}>{deck.name}</option>{/each}
      </select>
    </label>
    <div class="actions">
      <button class="quiet" onclick={() => (creating = true)}>+ Add topic</button>
    </div>
    <label class="field">
      Translation language
      <input maxlength="128" bind:value={translationLanguage} />
    </label>
    <label class="delete-confirmation">
      <input type="checkbox" bind:checked={suggestMissing} />Suggest missing translations with AI
    </label>
    <p class="caption">
      Extract vocabulary sends the selected file or its pages and your language choices to ChatGPT
      using your configured model and plan. Only send content you have permission to share.
    </p>
    {#if notice}<p role="alert">{notice}</p>{/if}
    <div class="actions">
      <button onclick={close}>Cancel</button>
      <button
        class="primary"
        disabled={!file || !topic || !translationLanguage.trim()}
        onclick={extract}
      >
        Extract vocabulary
      </button>
    </div>
  {/if}
</div>
