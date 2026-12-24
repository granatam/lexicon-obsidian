<script lang="ts">
  import type { Card } from "./codec";
  import CardMarkdown from "./CardMarkdown.svelte";
  import { markdownPreview } from "./card-markdown";
  import { proficiencyLabel } from "./languages";
  let { card, showTranslations = true }: { card: Card; showTranslations?: boolean } = $props();
</script>

{#each card.meanings as meaning (meaning.id)}
  {#if showTranslations || meaning.context || meaning.level || meaning.examples.length}
    <div class="meaning-summary">
      {#if showTranslations}<strong>
          {meaning.translations.map(markdownPreview).join(", ")}
        </strong>{/if}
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
  {/if}
{/each}
