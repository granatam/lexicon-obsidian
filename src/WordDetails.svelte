<script lang="ts">
  import type { Card } from "./codec";
  import CardMarkdown from "./CardMarkdown.svelte";
  import Disclosure from "./Disclosure.svelte";
  import MeaningSummary from "./MeaningSummary.svelte";

  let { card, expanded }: { card: Card; expanded: boolean } = $props();
</script>

<Disclosure class="word-disclosure" {expanded}>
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
</Disclosure>
