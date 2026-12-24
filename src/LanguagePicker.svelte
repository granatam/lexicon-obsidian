<script lang="ts">
  import Icon from "./Icon.svelte";
  import { searchLanguages } from "./languages";

  let {
    addedCodes,
    busy,
    add,
  }: { addedCodes: ReadonlySet<string>; busy: boolean; add: (code: string) => void } = $props();

  let query = $state("");
  let results = $state<HTMLUListElement>();
  let matches = $derived(searchLanguages(query));
</script>

<label class="field">
  <input
    data-dialog-focus
    type="search"
    aria-label="Search languages"
    placeholder="Search languages…"
    bind:value={query}
    oninput={() => results?.scrollTo(0, 0)}
  />
</label>
<ul class="plain-list language-results" role="list" aria-label="Languages" bind:this={results}>
  {#each matches as entry (entry.code)}
    {const added = $derived(addedCodes.has(entry.code))}
    <li>
      <button
        class="quiet list-row-link"
        aria-label={added ? `${entry.name} (added)` : `Add ${entry.name}`}
        disabled={added || busy}
        onclick={() => add(entry.code)}
      >
        <span class="flag" aria-hidden="true">{entry.flag}</span>
        <span class="list-row-label">
          <strong>{entry.name}</strong>
          {#if entry.autonym !== entry.name}<small lang={entry.code} dir="auto">
              {entry.autonym}
            </small>{/if}
        </span>
        <Icon name={added ? "check" : "add"} />
      </button>
    </li>
  {:else}
    <li class="empty"><span role="status">No matching languages.</span></li>
  {/each}
</ul>
