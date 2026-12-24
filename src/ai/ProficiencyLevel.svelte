<script lang="ts">
  import { proficiencyFor, proficiencyLabel, type Level } from "../languages";

  let {
    language,
    value = $bindable(),
    disabled,
    emptyLabel = "Not specified",
    savedLevel,
  }: {
    language: string;
    value: Level | undefined;
    disabled: boolean;
    emptyLabel?: string;
    savedLevel?: Level;
  } = $props();
  const proficiency = $derived(proficiencyFor(language));
</script>

<label class="field">
  Level
  <select {disabled} bind:value>
    <option value={undefined}>{emptyLabel}</option>
    {#if savedLevel && !proficiency.levels.includes(savedLevel)}
      <option value={savedLevel}>{proficiencyLabel(savedLevel)} (saved)</option>
    {/if}
    {#each proficiency.levels as level (level)}
      <option value={level}>{proficiencyLabel(level)}</option>
    {/each}
  </select>
</label>
