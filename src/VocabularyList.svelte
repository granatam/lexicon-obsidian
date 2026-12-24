<script lang="ts">
  import { tick, type Snippet } from "svelte";
  import Icon from "./Icon.svelte";
  import WordDetails from "./WordDetails.svelte";
  import { vocabularyPageSize, type VocabularyRow } from "./vocabulary";

  let {
    matches,
    action,
    topicName,
    emptyMessage,
    page: requestedPage = $bindable(),
    inspected = $bindable(),
  }: {
    matches: readonly VocabularyRow[];
    action: Snippet<[VocabularyRow]>;
    topicName?: (id: string) => string | undefined;
    emptyMessage: string;
    page: number;
    inspected: string | undefined;
  } = $props();
  let list = $state<HTMLUListElement>();
  let pageCount = $derived(Math.max(1, Math.ceil(matches.length / vocabularyPageSize)));
  let page = $derived(Math.min(requestedPage, pageCount - 1));
  let rows = $derived(matches.slice(page * vocabularyPageSize, (page + 1) * vocabularyPageSize));

  async function changePage(next: number) {
    inspected = undefined;
    requestedPage = next;
    await tick();
    list?.querySelector<HTMLElement>("[data-card-id]")?.focus();
  }
</script>

{#if matches.length}
  <ul class="dictionary-list" role="list" aria-label="Words" bind:this={list}>
    {#each rows as row (row.item.card.id)}
      {const card = $derived(row.item.card)}
      {const expandable = $derived(
        card.meanings.length > 1 ||
          card.meanings.some(
            ({ examples, context, level }) => examples.length || context || level,
          ) ||
          !!(card.exampleTranslation || card.hint),
      )}
      {const expanded = $derived(expandable && card.id === inspected)}
      {#snippet wordColumns()}
        <span class="dictionary-word">
          {row.front}
          {#if topicName}<small>{topicName(card.deck)}</small>{/if}
        </span>
        {#if !expanded || card.meanings.length === 1}
          <span class="dictionary-meaning">{row.back}</span>
        {/if}
        {#if expandable}<Icon name="chevron" />{/if}
      {/snippet}
      <li>
        <div class="word-item">
          {#if expandable}
            <button
              class="quiet word-row"
              aria-expanded={expanded}
              data-card-id={card.id}
              onclick={() => (inspected = expanded ? undefined : card.id)}
            >
              {@render wordColumns()}
            </button>
          {:else}
            <div class="word-row" data-card-id={card.id} tabindex="-1">
              {@render wordColumns()}
            </div>
          {/if}
          {@render action(row)}
        </div>
        {#if expandable}
          <WordDetails {card} {expanded} />
        {/if}
      </li>
    {/each}
  </ul>
  {#if pageCount > 1}
    <div class="dictionary-more actions">
      <button class="quiet" disabled={!page} onclick={() => changePage(page - 1)}>Previous</button>
      <span class="caption">{page + 1} / {pageCount}</span>
      <button class="quiet" disabled={page + 1 >= pageCount} onclick={() => changePage(page + 1)}>
        Next
      </button>
    </div>
  {/if}
{:else}
  <p class="empty">{emptyMessage}</p>
{/if}
