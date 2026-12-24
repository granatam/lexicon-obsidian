<script lang="ts">
  import CardMarkdown from "./CardMarkdown.svelte";
  import { markdownPreview } from "./card-markdown";
  import { proficiencyLabel } from "./languages";
  import type { Meaning } from "./meanings";
  let { meanings }: { meanings: readonly Meaning[] } = $props();
</script>

{#each meanings as meaning (meaning.id)}
  <div class="meaning-summary">
    {#if meaning.translations.length}
      <strong>{meaning.translations.map(markdownPreview).join(", ")}</strong>
    {/if}
    {#if meaning.context || meaning.level}
      <p class="caption">
        {[meaning.context, meaning.level && proficiencyLabel(meaning.level)]
          .filter(Boolean)
          .join(" · ")}
      </p>
    {/if}
    {#each meaning.examples as example, index (index)}
      <CardMarkdown source={example} />
    {/each}
  </div>
{/each}
