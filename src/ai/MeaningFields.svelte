<script lang="ts">
  import { levels, type MeaningContent } from "../meanings";
  let { meaning = $bindable(), disabled = false }: { meaning: MeaningContent; disabled?: boolean } =
    $props();
</script>

<div class="meaning-fields">
  {#each meaning.translations as _, index (index)}
    <label class="field">
      {index === 0 ? "Translation" : `Synonym ${index}`}
      <textarea rows="1" maxlength="8000" {disabled} bind:value={meaning.translations[index]}
      ></textarea>
    </label>
  {/each}
  <div class="actions">
    {#if meaning.translations.length < 8}
      <button type="button" {disabled} onclick={() => meaning.translations.push("")}>
        Add synonym
      </button>
    {/if}
    {#if meaning.translations.length > 1}
      <button type="button" {disabled} onclick={() => meaning.translations.pop()}>
        Remove last synonym
      </button>
    {/if}
  </div>
  {#each meaning.examples as _, index (index)}
    <label class="field">
      Example {index + 1}
      <textarea rows="2" maxlength="8000" {disabled} bind:value={meaning.examples[index]}
      ></textarea>
    </label>
  {/each}
  <div class="actions">
    {#if meaning.examples.length < 6}
      <button type="button" {disabled} onclick={() => meaning.examples.push("")}>
        Add example
      </button>
    {/if}
    {#if meaning.examples.length}
      <button type="button" {disabled} onclick={() => meaning.examples.pop()}>
        Remove last example
      </button>
    {/if}
  </div>
  <label class="field">
    Usage context (optional)
    <textarea rows="2" maxlength="8000" {disabled} bind:value={meaning.context}></textarea>
  </label>
  <label class="field">
    Level (optional)
    <select {disabled} bind:value={meaning.level}>
      <option value={undefined}>Not specified</option>
      {#each levels as level (level)}<option value={level}>{level}</option>{/each}
    </select>
  </label>
</div>
