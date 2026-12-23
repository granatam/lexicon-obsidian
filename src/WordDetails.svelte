<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Card } from "./codec";
  import CardMarkdown from "./CardMarkdown.svelte";

  let { card, expanded, meanings }: { card: Card; expanded: boolean; meanings: Snippet<[Card]> } =
    $props();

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
        {#if card.structured}{@render meanings(card)}{/if}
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
