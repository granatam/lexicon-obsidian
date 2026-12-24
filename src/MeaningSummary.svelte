<script lang="ts">
  import CardMarkdown from "./CardMarkdown.svelte";
  import { markdownPreview } from "./card-markdown";
  import { proficiencyLabel } from "./languages";
  import type { Meaning } from "./meanings";
  let {
    meanings,
    showTranslations = true,
  }: { meanings: readonly Meaning[]; showTranslations?: boolean } = $props();
  let visibleMeanings = $derived(
    showTranslations
      ? meanings
      : meanings.filter((meaning) => meaning.context || meaning.level || meaning.examples.length),
  );
</script>

{#each visibleMeanings as meaning (meaning.id)}
  <div class="meaning-summary">
    {#if showTranslations && meaning.translations.length}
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
