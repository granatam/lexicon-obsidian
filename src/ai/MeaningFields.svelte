<script lang="ts">
  import { exampleLimit, translationLimit, type MeaningContent } from "../meanings";
  import { proficiencyFor, proficiencyLabel } from "../languages";
  import { untrack, type Snippet } from "svelte";
  let {
    meaning = $bindable(),
    language,
    disabled = false,
    editor = false,
    actions,
    extra,
    populated = false,
  }: {
    meaning: MeaningContent;
    language: string;
    disabled?: boolean;
    editor?: boolean;
    actions?: Snippet;
    extra?: Snippet;
    populated?: boolean;
  } = $props();
  let proficiency = $derived(proficiencyFor(language));
  // Keep the original value selectable when editing vocabulary saved under a different system.
  const originalLevel = untrack(() => meaning.level);
</script>

<div class="meaning-fields">
  {#each meaning.translations as _, index (index)}
    <label class="field">
      {index === 0 ? (editor ? "Meaning" : "Translation") : `Synonym ${index}`}
      <textarea
        rows="1"
        required={index === 0}
        maxlength="8000"
        {disabled}
        bind:value={meaning.translations[index]}></textarea>
    </label>
  {/each}
  <div class="actions">
    {#if meaning.translations.length < translationLimit}
      <button type="button" class="quiet" {disabled} onclick={() => meaning.translations.push("")}>
        <span aria-hidden="true">+</span>
        Add synonym
      </button>
    {/if}
    {#if meaning.translations.length > 1}
      <button type="button" {disabled} onclick={() => meaning.translations.pop()}>
        Remove last synonym
      </button>
    {/if}
  </div>
  {@render actions?.()}
  <details
    class="examples"
    open={!editor || populated || !!meaning.examples.length || !!meaning.context || !!meaning.level}
  >
    <summary>Examples and hints <small>Optional</small></summary>
    <div class="meaning-fields">
      {#each Array(Math.max(1, meaning.examples.length)) as _, index (index)}
        <label class="field">
          {index === 0 ? "Example" : `Example ${index + 1}`}
          <textarea rows="1" maxlength="8000" {disabled} bind:value={meaning.examples[index]}
          ></textarea>
        </label>
      {/each}
      <div class="actions">
        {#if meaning.examples.length && meaning.examples.length < exampleLimit}
          <button type="button" {disabled} onclick={() => meaning.examples.push("")}>
            Add example
          </button>
        {/if}
        {#if meaning.examples.length > 1}
          <button type="button" {disabled} onclick={() => meaning.examples.pop()}>
            Remove last example
          </button>
        {/if}
      </div>
      {@render extra?.()}
      <details open={!!meaning.context || !!meaning.level}>
        <summary>Usage context and level</summary>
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
            {#each proficiency.levels as level (level)}<option value={level}>
                {proficiencyLabel(level)}
              </option>{/each}
          </select>
        </label>
      </details>
    </div>
  </details>
</div>
