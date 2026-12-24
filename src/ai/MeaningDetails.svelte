<script lang="ts">
  import { untrack } from "svelte";
  import type { MeaningContent } from "../meanings";
  import ProficiencyLevel from "./ProficiencyLevel.svelte";

  let {
    meaning = $bindable(),
    language,
    disabled,
  }: { meaning: MeaningContent; language: string; disabled: boolean } = $props();
  // Keep the original value selectable when editing vocabulary saved under a different system.
  const savedLevel = untrack(() => meaning.level);
</script>

<label class="field">
  Usage context
  <textarea rows="2" maxlength="8000" {disabled} bind:value={meaning.context}></textarea>
</label>
<ProficiencyLevel {language} {disabled} {savedLevel} bind:value={meaning.level} />
