<script lang="ts">
  import { untrack } from "svelte";
  import { proficiencyFor, proficiencyLabel } from "../languages";
  import type { MeaningContent } from "../meanings";

  let {
    meaning = $bindable(),
    language,
    disabled,
  }: { meaning: MeaningContent; language: string; disabled: boolean } = $props();
  const proficiency = $derived(proficiencyFor(language));
  // Keep the original value selectable when editing vocabulary saved under a different system.
  const originalLevel = untrack(() => meaning.level);
</script>

<label class="field">
  Usage context
  <textarea rows="2" maxlength="8000" {disabled} bind:value={meaning.context}></textarea>
</label>
<label class="field">
  Level
  <select {disabled} bind:value={meaning.level}>
    <option value={undefined}>Not specified</option>
    {#if originalLevel && !proficiency.levels.includes(originalLevel)}
      <option value={originalLevel}>{proficiencyLabel(originalLevel)} (saved)</option>
    {/if}
    {#each proficiency.levels as level (level)}
      <option value={level}>{proficiencyLabel(level)}</option>
    {/each}
  </select>
</label>
