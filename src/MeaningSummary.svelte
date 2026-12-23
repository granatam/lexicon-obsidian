<script lang="ts">
  import type { Card } from "./codec";
  import CardMarkdown from "./CardMarkdown.svelte";
  import { markdownPreview } from "./card-markdown";
  let { card }: { card: Card } = $props();
</script>

{#each card.meanings as meaning (meaning.id)}
  <div class="meaning-summary">
    <strong>{meaning.translations.map(markdownPreview).join(", ")}</strong>
    {#if meaning.context || meaning.level}
      <p class="caption">{[meaning.context, meaning.level].filter(Boolean).join(" · ")}</p>
    {/if}
    {#each meaning.examples as example, index (index)}
      <CardMarkdown source={example} />
    {/each}
  </div>
{/each}
