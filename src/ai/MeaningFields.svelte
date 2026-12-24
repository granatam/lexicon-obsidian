<script lang="ts">
  import type { MeaningContent } from "../meanings";
  import MeaningTranslations from "./MeaningTranslations.svelte";
  import MeaningExamples from "./MeaningExamples.svelte";
  import MeaningDetails from "./MeaningDetails.svelte";
  let {
    meaning = $bindable(),
    language,
    disabled = false,
  }: {
    meaning: MeaningContent;
    language: string;
    disabled?: boolean;
  } = $props();
</script>

<div class="meaning-fields">
  <MeaningTranslations bind:translations={meaning.translations} {disabled} />
  <details class="examples" open>
    <summary>Examples and hints <small>Optional</small></summary>
    <div class="meaning-fields">
      <MeaningExamples bind:examples={meaning.examples} {disabled} />
      <details open={!!meaning.context || !!meaning.level}>
        <summary>Usage context and level</summary>
        <MeaningDetails bind:meaning {language} {disabled} />
      </details>
    </div>
  </details>
</div>
