<script lang="ts">
  import { loadPdfJs } from "obsidian";
  import { tick } from "svelte";
  import { topicNameKey, type Deck } from "../codec";
  import { activeCards, type Library } from "../library";
  import TranslationLanguage from "./TranslationLanguage.svelte";
  import { meaningLimit } from "../meanings";
  import {
    cleanCard,
    completeCard,
    ImportIndex,
    type ConfirmedCard,
    type ImportResult,
  } from "../import";
  import { csvAccept, csvRequirements, isCsv, readCsv } from "../csv-import";
  import { aiMessage } from "./chatgpt-auth";
  import { vocabularyRequest } from "./vocabulary-request";
  import type { VocabularyProvider } from "./chatgpt-provider";
  import type { Candidate } from "./extraction";
  import { extractFile, sourceAccept, sourceLimits, sourceType } from "./sources";
  import MeaningFields from "./MeaningFields.svelte";
  import NewTopic from "../NewTopic.svelte";
  import Icon from "../Icon.svelte";

  let {
    provider,
    lib,
    language,
    languageName,
    translationFor,
    chooseTranslation,
    createTopic,
    persist,
    open,
    close,
    saving,
    dirty = $bindable(false),
  }: {
    provider?: VocabularyProvider;
    lib: Library;
    language: string;
    languageName: string;
    translationFor: (topic?: Deck) => string;
    chooseTranslation: (value: string) => void;
    createTopic: (name: string, language: string) => Promise<string | undefined>;
    persist: (cards: ConfirmedCard[]) => Promise<ImportResult | undefined>;
    open: (deck: Deck) => void;
    close: () => void;
    saving: boolean;
    dirty?: boolean;
  } = $props();

  type Row = Omit<Candidate, "topic"> & {
    sourceWord: string;
    topicId: string;
    selected: boolean;
    reviewedOverlap: boolean;
    editing: boolean;
    failure?: string;
  };
  const pageSize = 10;
  const importId = $props.id();
  const formatsId = `${importId}-formats`;
  const requirementsId = `${importId}-requirements`;
  const createTopicOption = "create-topic";
  let topics = $derived(lib.decks.filter((d) => d.language === language));
  let topicIds = $derived(new Set(topics.map(({ id }) => id)));
  let topicsByName = $derived(new Map(topics.map(({ name, id }) => [topicNameKey(name), id])));
  let mode = $state<"automatic" | "manual">("automatic");
  let topicId = $state("");
  let topic = $derived(topics.find((d) => d.id === topicId));
  let translationLanguage = $derived(translationFor(mode === "manual" ? topic : undefined));
  let creating = $state(false);
  let name = $state("");
  let suggestMissing = $state(false);
  let checkTranslations = $state(false);
  let fillExamples = $state(false);
  let fillHints = $state(false);
  let showPrivacy = $state(false);
  let file = $state.raw<File>();
  let csv = $derived(!!file && isCsv(file));
  let aiOptions = $derived(!!provider && !csv);
  let manual = $derived(!aiOptions || mode === "manual");
  let canRead = $derived(
    !saving && !!file && (csv || (!!provider && !!translationLanguage)) && (!manual || !!topic),
  );
  let input = $state<HTMLInputElement>();
  let sourceAction = $state<HTMLButtonElement>();
  let notice = $state("");
  const request = vocabularyRequest((message) => (notice = message));
  let progress = $state("");
  let total = $state(0);
  let rows = $state<Row[]>([]);
  let proposedTopics = $state.raw(new Map<string, string>());
  let page = $state(0);
  let pages = $derived(Math.max(1, Math.ceil(rows.length / pageSize)));
  let current = $derived(Math.min(page, pages - 1));
  let title = $state<HTMLElement>();
  let topicControl = $state<HTMLElement>();
  let imported = $state(0);
  let addedTopics = $state<string[]>([]);
  let destinations = $derived(topics.filter(({ id }) => addedTopics.includes(id)));
  let finished = $state(false);
  let existing = $derived(new ImportIndex(activeCards(lib, language)));
  // Only earlier selected rows count as duplicates. An edit or deselection
  // can therefore make a later row eligible, even on a different page.
  function reviewRows(mode: "current" | "initial" | "all") {
    const batch = new ImportIndex();
    return rows.map((row) => {
      const card = cleanCard(row);
      const libraryMatch = existing.match(card);
      const batchMatch = batch.match(card);
      const exact = libraryMatch === "exact" || batchMatch === "exact";
      const duplicate = !!libraryMatch || !!batchMatch;
      const valid = completeCard(row);
      const selected =
        mode === "current"
          ? row.selected && !exact && (!duplicate || row.reviewedOverlap)
          : valid &&
            !duplicate &&
            (mode === "all" ||
              (!row.uncertain && !row.meanings.some((m) => m.generated || m.translationReview)));
      if (selected) batch.add(card);
      return { row, card, duplicate, exact, selected, valid, libraryMatch };
    });
  }
  let reviewed = $derived(reviewRows("current"));
  let selection = $derived(reviewed.filter((entry) => entry.selected));
  const hasDestination = (id: string) => topicIds.has(id) || proposedTopics.has(id);
  let missingTopic = $derived(selection.some(({ row }) => !hasDestination(row.topicId)));
  let unassignedRows = $derived(rows.filter((row) => !hasDestination(row.topicId)));
  let canImport = $derived(
    !saving && !missingTopic && selection.length > 0 && selection.every((entry) => entry.valid),
  );
  $effect(() => {
    dirty = (creating && !!name.trim()) || (!!total && (!finished || !!rows.length));
  });

  async function choose(files: FileList | null) {
    if (files?.length !== 1) {
      notice = "Choose one file at a time.";
      return;
    }
    try {
      if (!isCsv(files[0])) {
        if (!provider) {
          notice = "Choose a CSV file.";
          return;
        }
        sourceType(files[0]);
      }
    } catch (error) {
      notice = aiMessage(error);
      return;
    }
    const hadFile = !!file;
    file = files[0];
    notice = "";
    if (!hadFile) {
      await tick();
      sourceAction?.focus();
    }
  }

  async function removeFile() {
    file = undefined;
    notice = "";
    await tick();
    sourceAction?.focus();
  }

  async function startTopic() {
    creating = true;
    await focusTitle();
  }

  async function finishTopic() {
    creating = false;
    name = "";
    await tick();
    topicControl?.focus();
  }

  async function addTopic() {
    if (saving || !name.trim()) return;
    const id = await createTopic(name, language);
    if (id) {
      if (!total) topicId = id;
      await finishTopic();
    }
  }

  function selectEligible(mode: "initial" | "all") {
    for (const { row, selected } of reviewRows(mode)) {
      row.selected = selected;
      row.reviewedOverlap = false;
    }
  }

  function currentReview(row: Row, meaning: Row["meanings"][number]) {
    const review = meaning.translationReview;
    if (
      review &&
      row.word.trim() === row.sourceWord &&
      meaning.translations.length === review.original.length &&
      meaning.translations.every((translation, i) => translation.trim() === review.original[i])
    )
      return review;
  }

  function cancel() {
    request.cancel();
    notice = csv ? "CSV reading cancelled." : "Extraction cancelled.";
  }

  async function focusTitle() {
    await tick();
    title?.focus();
    title?.scrollIntoView({ block: "nearest" });
  }

  async function extract() {
    const source = file;
    if (!source || !canRead || $request) return;
    const manualTopic = manual ? topic : undefined;
    const ai = provider;
    // Keep indexes tied to the exact topic list authorized for this request.
    const candidates = manual ? undefined : topics;
    const options = {
      language: manualTopic?.studyLanguage ?? language,
      translationLanguage,
      suggestMissing,
      checkTranslations,
      fillExamples,
      fillHints,
      topicNames: candidates?.map(({ name }) => name),
    };
    const cards = await request.run(async (signal): Promise<Candidate[] | undefined> => {
      if (isCsv(source)) {
        progress = "Reading CSV…";
        try {
          return (await readCsv(source)).map(({ word, translation }) => ({
            word,
            uncertain: false,
            meanings: [{ translations: [translation], examples: [], generated: false }],
          }));
        } catch (error) {
          if (!signal.aborted)
            notice = error instanceof Error ? error.message : "Could not read the CSV file.";
          return;
        }
      }
      if (ai)
        return extractFile(
          ai,
          options,
          source,
          loadPdfJs,
          signal,
          (message) => (progress = message),
        );
    });
    if (!cards) return;
    total = cards.length;
    const proposals = new Map<string, string>();
    function destination(suggestion: Candidate["topic"]) {
      if (manualTopic) return manualTopic.id;
      if (typeof suggestion === "number") return candidates?.[suggestion]?.id ?? "";
      if (suggestion === undefined) return "";
      const key = topicNameKey(suggestion);
      const existing = topicsByName.get(key);
      if (existing) return existing;
      const id = `new:${key}`;
      if (!proposals.has(id)) proposals.set(id, suggestion);
      return id;
    }
    rows = cards.map(({ topic: suggested, ...card }) => ({
      ...card,
      sourceWord: card.word,
      topicId: destination(suggested),
      selected: false,
      reviewedOverlap: false,
      editing: false,
      meanings: card.meanings.map((m) =>
        m.translations.length ? m : { ...m, translations: [""] },
      ),
    }));
    proposedTopics = proposals;
    selectEligible("initial");
    file = undefined;
    void focusTitle();
  }

  async function confirm() {
    if (!canImport) return;
    const chosen = selection;
    const result = await persist(
      chosen.map(({ card, row }) => {
        const newTopic = proposedTopics.get(row.topicId);
        return {
          ...card,
          ...(newTopic ? { newTopic } : { topicId: row.topicId }),
          reviewedOverlap: row.reviewedOverlap,
        };
      }),
    );
    if (!result) return;
    imported += result.added;
    addedTopics = [...new Set([...addedTopics, ...result.addedTopics])];
    // Keep the editable drafts of failed rows only; a retry cannot re-save successes.
    rows = result.failures.map(({ index, message }) => {
      const row = chosen[index].row;
      const proposal = proposedTopics.get(row.topicId);
      if (proposal) row.topicId = topicsByName.get(topicNameKey(proposal)) ?? row.topicId;
      row.failure = message;
      return row;
    });
    proposedTopics = new Map(
      [...proposedTopics].filter(([, name]) => !topicsByName.has(topicNameKey(name))),
    );
    finished = true;
    await focusTitle();
  }
</script>

{#snippet topicOptions()}
  <option value="">Choose a topic</option>
  {#each topics as deck (deck.id)}<option value={deck.id}>{deck.name}</option>{/each}
{/snippet}

{#snippet previewTopicOptions()}
  {@render topicOptions()}
  {#each proposedTopics as [id, name] (id)}
    <option value={id}>New topic: {name}</option>
  {/each}
{/snippet}

<div class="meaning-fields ai-import">
  {#if creating}
    <h3 tabindex="-1" bind:this={title}>New topic</h3>
    <NewTopic bind:name language={languageName} {saving} cancel={finishTopic} create={addTopic} />
  {:else if finished}
    <h3 tabindex="-1" bind:this={title}>Import complete</h3>
    <p role="status">
      {imported} imported · {total - imported - rows.length} skipped · {rows.length} failed
    </p>
    {#if rows.length}
      <ul>
        {#each rows as row}<li>{row.word}: {row.failure}</li>{/each}
      </ul>
      <button
        onclick={() => {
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
      {#each destinations as destination (destination.id)}
        <button class="primary" onclick={() => open(destination)}>
          {destinations.length === 1 ? "Open destination topic" : `Open ${destination.name}`}
        </button>
      {/each}
    </div>
  {:else if total}
    <h3 class="ai-review-title" tabindex="-1" bind:this={title}>Review extracted cards</h3>
    <p role="status">{total} extracted · {selection.length} selected</p>
    <p class="caption">
      Check spelling and translations. Select all skips duplicates and incomplete cards. Select a
      possible duplicate individually to keep a distinct meaning.
    </p>
    {#if checkTranslations}
      <p class="caption">
        Suggested corrections are applied only when you choose Apply correction.
      </p>
    {/if}
    {#if missingTopic}
      <p class="caption" role="status">Choose a topic for every selected card.</p>
    {/if}
    {#if unassignedRows.length && (topics.length || proposedTopics.size)}
      <label class="field">
        Set topic for unassigned cards
        <select
          disabled={saving}
          value=""
          onchange={(e) => {
            const id = e.currentTarget.value;
            if (!id) return;
            for (const row of unassignedRows) row.topicId = id;
            void focusTitle();
          }}
        >
          {@render previewTopicOptions()}
        </select>
      </label>
    {/if}
    <div class="actions">
      <button disabled={saving} bind:this={topicControl} onclick={startTopic}>+ Add topic</button>
      <button disabled={saving} onclick={() => selectEligible("all")}>Select all</button>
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
          <label class="field">
            Destination topic
            <select
              value={hasDestination(row.topicId) ? row.topicId : ""}
              disabled={saving}
              oninput={(e) => e.stopPropagation()}
              onchange={(e) => (row.topicId = e.currentTarget.value)}
            >
              {@render previewTopicOptions()}
            </select>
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
            {const review = $derived(currentReview(row, meaning))}
            <div class="meaning-summary">
              {#if row.meanings.length > 1}<strong>Meaning {i + 1}</strong>{/if}
              {#if meaning.generated}<small class="import-warning">
                  AI-generated translation
                </small>{/if}
              {#if meaning.exampleGenerated}<small class="caption">AI-generated example</small>{/if}
              {#if row.editing}
                <MeaningFields bind:meaning={row.meanings[i]} {language} disabled={saving} />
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
              {#if review}
                <p class="import-warning">Translation check: {review.issue}</p>
                {#if review.sourceGloss.length}
                  <p class="caption">Source gloss: {review.sourceGloss.join(", ")}</p>
                {/if}
                {#if review.suggested.length}
                  <p>Suggested translation: {review.suggested.join(", ")}</p>
                {/if}
                <div class="actions">
                  {#if review.suggested.length}
                    <button
                      disabled={saving}
                      onclick={() => {
                        meaning.translations = [...review.suggested];
                        meaning.translationReview = undefined;
                        meaning.generated = true;
                        row.reviewedOverlap = false;
                      }}
                    >
                      Apply correction
                    </button>
                  {/if}
                  <button disabled={saving} onclick={() => (meaning.translationReview = undefined)}>
                    Keep current translation
                  </button>
                </div>
              {/if}
            </div>
          {/each}
          {#if row.hintGenerated}<small class="caption">AI-generated hint</small>{/if}
          {#if row.editing}
            <label class="field">
              Hint
              <textarea rows="1" maxlength="8000" disabled={saving} bind:value={row.hint}
              ></textarea>
            </label>
          {:else if row.hint}
            <p class="caption">Hint: {row.hint}</p>
          {/if}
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
      <button class="quiet" disabled={saving} onclick={close}>Cancel</button>
      <button class="primary" disabled={!canImport} onclick={confirm}>
        {saving ? "Importing…" : `Import ${selection.length} selected`}
      </button>
    </div>
  {:else if $request}
    <p role="status">{progress}</p>
    <button class="quiet" onclick={cancel}>{csv ? "Cancel reading" : "Cancel extraction"}</button>
  {:else}
    <input
      hidden
      type="file"
      accept={provider ? `${sourceAccept},${csvAccept}` : csvAccept}
      bind:this={input}
      onchange={(e) => {
        choose(e.currentTarget.files);
        e.currentTarget.value = "";
      }}
    />
    <div
      class={["import-source", { "has-file": file }]}
      role="group"
      aria-label="Source file"
      ondragover={(e) => e.preventDefault()}
      ondrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        choose(e.dataTransfer?.files ?? null);
      }}
    >
      {#if file}
        <div class="import-file">
          <strong>{file.name}</strong>
          <small>
            {file.size < 1024 ? `${file.size} B` : `${(file.size / 1024).toFixed(1)} KiB`}
          </small>
        </div>
        <button class="quiet" bind:this={sourceAction} data-dialog-focus onclick={removeFile}>
          Remove file
        </button>
      {:else}
        <button
          class="quiet import-picker"
          bind:this={sourceAction}
          data-dialog-focus
          aria-describedby={formatsId}
          onclick={() => input?.click()}
        >
          <Icon name="file-up" />
          <strong>Choose a file or drop it here</strong>
        </button>
        <div class="import-formats">
          <small id={formatsId}>{provider ? "CSV, JPG, PNG, PDF or TXT" : "CSV"}</small>
          <button
            class="quiet icon file-requirements-trigger"
            aria-label="File requirements"
            popovertarget={requirementsId}
          >
            <Icon name="info" />
          </button>
        </div>
      {/if}
    </div>
    <div class="file-requirements" id={requirementsId} popover="auto">
      <h3>File requirements</h3>
      <p>{csvRequirements}</p>
      {#if provider}
        <p>Choose one non-empty file. {sourceLimits}.</p>
        <p>
          Photos must be 25 megapixels or less. PDFs must be unlocked. Export Goodnotes pages as PDF
          or images, and convert HEIC or HEIF photos to JPG or PNG.
        </p>
      {/if}
      <div class="actions dialog-footer">
        <button popovertarget={requirementsId} popovertargetaction="hide">Done</button>
      </div>
    </div>
    <fieldset class="import-options" disabled={saving}>
      <legend>Organize words</legend>
      {#if aiOptions}
        <label class="import-option automatic-topics">
          <input type="radio" name={`${importId}-topic`} bind:group={mode} value="automatic" />
          <Icon name="sparkles" /> Automatically assign topics
        </label>
        <label class="import-option">
          <input type="radio" name={`${importId}-topic`} bind:group={mode} value="manual" />
          <Icon name="folder" /> Choose a topic
        </label>
      {/if}
      {#if manual}
        <select
          aria-label="Destination topic"
          bind:this={topicControl}
          value={topic ? topicId : ""}
          onchange={(e) => {
            const id = e.currentTarget.value;
            if (id === createTopicOption) void startTopic();
            else topicId = id;
          }}
        >
          {@render topicOptions()}
          <option value={createTopicOption}>Create new topic…</option>
        </select>
      {:else}
        <p class="caption">Use matching topics or suggest new ones for you to review.</p>
      {/if}
    </fieldset>
    {#if aiOptions}
      <fieldset class="import-options" disabled={saving}>
        <legend>Translations, examples and hints</legend>
        <TranslationLanguage value={translationLanguage} change={chooseTranslation} />
        <label class="import-option">
          <input type="checkbox" bind:checked={suggestMissing} /> Fill in missing translations
        </label>
        <label class="import-option">
          <input type="checkbox" bind:checked={checkTranslations} /> Check existing translations
        </label>
        <label class="import-option">
          <input type="checkbox" bind:checked={fillExamples} /> Fill in missing examples
        </label>
        <label class="import-option">
          <input type="checkbox" bind:checked={fillHints} /> Fill in missing hints
        </label>
        <p class="caption">
          Existing glosses in another language are translated for you to review.
        </p>
      </fieldset>
      <div class="import-privacy">
        <p class="caption">
          Extraction sends source content to ChatGPT. Only share what you have permission to send.
        </p>
        <details class="privacy-disclosure" bind:open={showPrivacy}>
          <summary><Icon name="chevron" /> What is shared?</summary>
          <div class="caption import-privacy-details">
            <p>
              Your configured ChatGPT model receives the source content, the study and translation
              languages, and the selected options for translations, examples and hints. Requests use
              your ChatGPT plan.
            </p>
            <p>
              {#if mode === "manual"}
                Your chosen topic name stays local.
              {:else if topics.length}
                Automatic assignment also sends existing topic names in this language.
              {/if}
              Existing vocabulary stays local.
            </p>
            <p>Photos and single-page PDFs sent as files include any embedded metadata.</p>
          </div>
        </details>
      </div>
    {/if}
    {#if notice}<p role="alert">{notice}</p>{/if}
    <div class="actions editor-footer">
      <button class="quiet" onclick={close}>Cancel</button>
      <button class="primary" disabled={!canRead} onclick={extract}>
        {aiOptions ? "Extract words" : "Review CSV"}
      </button>
    </div>
  {/if}
</div>
