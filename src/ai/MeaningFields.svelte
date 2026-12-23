<script lang="ts">
  import { exampleLimit, levels, translationLimit, type MeaningContent } from "../meanings";
  import type { Snippet } from "svelte";
  let {
    meaning = $bindable(),
    disabled = false,
    editor = false,
    actions,
    extra,
    populated = false,
  }: {
    meaning: MeaningContent;
    disabled?: boolean;
    editor?: boolean;
    actions?: Snippet;
    extra?: Snippet;
    populated?: boolean;
  } = $props();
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
            {#each levels as level (level)}<option value={level}>{level}</option>{/each}
          </select>
        </label>
      </details>
    </div>
  </details>
</div>
