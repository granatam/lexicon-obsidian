<script lang="ts">
  import type { Card } from "./codec";
  import CardMarkdown from "./CardMarkdown.svelte";
  import MeaningSummary from "./MeaningSummary.svelte";

  let { card, expanded }: { card: Card; expanded: boolean } = $props();

  // Parse Markdown only on first disclosure. Keep it through closing and reversals.
  let mounted = $state(false);
  $effect(() => {
    if (expanded) mounted = true;
  });
</script>

<div class="word-disclosure" inert={!expanded}>
  <div>
    {#if mounted}
      <div class="word-details">
        {#if card.structured}<MeaningSummary {card} />{/if}
        {#if (!card.structured && card.example) || card.exampleTranslation}
          <p class="caption">Example</p>
          {#if !card.structured && card.example}<CardMarkdown source={card.example} />{/if}
          {#if card.exampleTranslation}
            <div class="caption"><CardMarkdown source={card.exampleTranslation} /></div>
          {/if}
        {/if}
        {#if card.hint}<p class="caption">Hint: {card.hint}</p>{/if}
      </div>
    {/if}
  </div>
</div>
