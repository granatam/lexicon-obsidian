<script lang="ts">
  import { untrack } from "svelte";
  import { normalizeVocabulary, sameMeaning, sameSuggestion, type Suggestion } from "../meanings";
  import MeaningFields from "./MeaningFields.svelte";

  let {
    suggestions,
    vocabulary,
    onConfirm,
    onCancel,
    onRegenerate,
    disabled,
    saving = false,
    draft = false,
    chooseWord = false,
  }: {
    suggestions: Suggestion[];
    vocabulary: readonly Suggestion[];
    onConfirm: (selected: Suggestion[]) => void;
    onCancel: () => void;
    onRegenerate?: () => void;
    disabled: boolean;
    saving?: boolean;
    draft?: boolean;
    chooseWord?: boolean;
  } = $props();
  const libraryIndex = $derived.by(() => {
    const index = new Map<string, Suggestion[]>();
    for (const entry of vocabulary) {
      const key = normalizeVocabulary(entry.word);
      const list = index.get(key) ?? [];
      list.push(entry);
      index.set(key, list);
    }
    return index;
  });
  const duplicateInLibrary = (entry: Suggestion) =>
    libraryIndex.get(normalizeVocabulary(entry.word))?.some((card) => sameMeaning(entry, card)) ??
    false;
  let rows = $state(
    untrack(() =>
      suggestions.map((entry, index) => ({
        entry: { ...entry, translations: [...entry.translations], examples: [...entry.examples] },
        selected: draft ? index === 0 : !duplicateInLibrary(entry),
        editing: false,
      })),
    ),
  );
  let reviewed = $derived(
    rows.map((row, i) => ({
      row,
      duplicate:
        duplicateInLibrary(row.entry) ||
        rows.slice(0, i).some((other) => other.selected && sameSuggestion(row.entry, other.entry)),
    })),
  );
  let selected = $derived(reviewed.filter(({ row, duplicate }) => row.selected && !duplicate));
  const complete = (entry: Suggestion) =>
    !!entry.word.trim() && entry.translations.some((value) => value.trim());
  function confirm() {
    onConfirm(
      selected.map(({ row: { entry } }) => ({
        ...entry,
        word: entry.word.trim(),
        translations: [...new Set(entry.translations.map((value) => value.trim()).filter(Boolean))],
        examples: entry.examples.map((value) => value.trim()).filter(Boolean),
        context: entry.context?.trim() || undefined,
      })),
    );
  }
  function selectAll() {
    // Keep an earlier selected sense when the preview contains duplicates.
    const chosen: Suggestion[] = [];
    for (const row of rows) {
      row.selected =
        !duplicateInLibrary(row.entry) && !chosen.some((entry) => sameSuggestion(entry, row.entry));
      if (row.selected) chosen.push(row.entry);
    }
  }
</script>

<div class="meaning-fields">
  <p role="status">{selected.length} selected</p>
  {#if onRegenerate}
    <div class="actions">
      <button type="button" {disabled} onclick={selectAll}>Select all</button>
      <button
        type="button"
        {disabled}
        onclick={() => rows.forEach((row) => (row.selected = false))}
      >
        Deselect all
      </button>
    </div>
  {/if}
  <ul class="suggestion-list">
    {#each reviewed as { row, duplicate }, index (index)}
      <li class="meaning-fields">
        <label class="delete-confirmation">
          {#if chooseWord}
            <input
              type="radio"
              name="candidate"
              checked={row.selected}
              onchange={() => rows.forEach((other, i) => (other.selected = i === index))}
              {disabled}
            />
          {:else}
            <input type="checkbox" bind:checked={row.selected} disabled={disabled || duplicate} />
          {/if}
          <span>
            <strong>{row.entry.word}</strong> — {row.entry.translations.join(", ")}
            {#if duplicate}<small> · Duplicate</small>{/if}
          </span>
        </label>
        {#each row.entry.examples as example, exampleIndex (exampleIndex)}<p>{example}</p>{/each}
        {#if row.entry.exampleTranslation}<p>{row.entry.exampleTranslation}</p>{/if}
        {#if row.entry.hint}<p>Hint: {row.entry.hint}</p>{/if}
        {#if row.entry.context}<p class="caption">{row.entry.context}</p>{/if}
        {#if row.entry.level}<p class="caption">{row.entry.level}</p>{/if}
        <div class="actions">
          <button
            type="button"
            {disabled}
            aria-expanded={row.editing}
            onclick={() => (row.editing = !row.editing)}
          >
            {row.editing ? "Done editing" : "Edit suggestion"}
          </button>
        </div>
        {#if row.editing}
          {#if !draft || chooseWord}<label class="field">
              Word
              <input maxlength="300" {disabled} bind:value={row.entry.word} />
            </label>{/if}
          {#if draft}
            <label class="field">
              Example translation<input maxlength="800" bind:value={row.entry.exampleTranslation} />
            </label>
            <label class="field">Hint<input maxlength="800" bind:value={row.entry.hint} /></label>
          {/if}
          <MeaningFields bind:meaning={row.entry} {disabled} />
        {/if}
      </li>
    {/each}
  </ul>
  <div class="actions">
    <button type="button" {disabled} onclick={onCancel}>Cancel preview</button>
    {#if onRegenerate}<button type="button" {disabled} onclick={onRegenerate}>
        Regenerate
      </button>{/if}
    <button
      type="button"
      class="primary"
      disabled={disabled || !selected.length || selected.some(({ row }) => !complete(row.entry))}
      onclick={confirm}
    >
      {saving ? "Saving…" : draft ? "Apply selected" : "Add selected"}
    </button>
  </div>
</div>
