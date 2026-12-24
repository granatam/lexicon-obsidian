<script lang="ts">
  import CardMarkdown from "./CardMarkdown.svelte";
  import Disclosure from "./Disclosure.svelte";
  import MeaningSummary from "./MeaningSummary.svelte";
  import type { VocabularyDetails } from "./vocabulary";

  let { details, expanded }: { details: VocabularyDetails; expanded: boolean } = $props();
</script>

<Disclosure class="word-disclosure" {expanded}>
  <div class="word-details">
    <MeaningSummary meanings={details.meanings} />
    {#if details.exampleTranslation}
      <div class="caption"><CardMarkdown source={details.exampleTranslation} /></div>
    {/if}
    {#if details.hint}<p class="caption">Hint: {details.hint}</p>{/if}
  </div>
</Disclosure>
