<script lang="ts">
  import type { App } from "obsidian";
  import type { Snippet } from "svelte";
  import Dialog from "./Dialog.svelte";
  import Icon from "./Icon.svelte";
  import VocabularyList from "./VocabularyList.svelte";
  import { number } from "./format";
  import type { Item } from "./library";
  import { indexVocabulary, matchVocabulary, type VocabularyRow } from "./vocabulary";

  let {
    app,
    name,
    items,
    locale,
    topicName,
    action,
    trigger,
    dismiss,
  }: {
    app: App;
    name: string;
    items: readonly Item[];
    locale: string;
    topicName?: (id: string) => string | undefined;
    action: Snippet<[VocabularyRow]>;
    trigger: HTMLElement;
    dismiss: () => void;
  } = $props();

  let query = $state("");
  let page = $state(0);
  let inspected = $state<string>();
  let input = $state<HTMLInputElement>();
  let results = $state<HTMLDivElement>();
  let vocabulary = $derived(indexVocabulary(items, locale));
  let matches = $derived(matchVocabulary(vocabulary, query, locale));

  function resetResults() {
    page = 0;
    inspected = undefined;
    results?.scrollTo(0, 0);
  }
</script>

<Dialog {app} title="Search vocabulary" {dismiss} restoreFocus={trigger} variant="search">
  <div class="search-field" role="search">
    <Icon name="search" />
    <input
      bind:this={input}
      data-dialog-focus
      type="search"
      enterkeyhint="search"
      autocomplete="off"
      autocapitalize="off"
      spellcheck="false"
      aria-label={`Search words in ${name}`}
      placeholder="Word or translation"
      bind:value={query}
      oninput={resetResults}
      onkeydown={(event) => {
        if (event.key === "Enter" && !event.isComposing) results?.focus({ preventScroll: true });
      }}
    />
    {#if query}
      <button
        class="quiet icon clear-search"
        aria-label="Clear search"
        onclick={() => {
          query = "";
          resetResults();
          input?.focus({ preventScroll: true });
        }}
      >
        <Icon name="close" />
      </button>
    {/if}
  </div>
  <p class="caption" role="status">
    {number.format(matches.length)}
    {matches.length === 1 ? "card" : "cards"}
  </p>
  <div
    class="search-results"
    role="region"
    aria-label="Search results"
    tabindex="-1"
    bind:this={results}
  >
    <VocabularyList
      {matches}
      {action}
      {topicName}
      emptyMessage={items.length
        ? "No matching words."
        : topicName
          ? "No words in this language yet."
          : "No words in this topic yet."}
      bind:page
      bind:inspected
    />
  </div>
</Dialog>
