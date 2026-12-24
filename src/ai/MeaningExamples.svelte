<script lang="ts">
  import type { Snippet } from "svelte";
  import { exampleLimit } from "../meanings";

  let {
    examples = $bindable(),
    exampleNote,
    disabled,
  }: {
    examples: string[];
    exampleNote?: Snippet;
    disabled: boolean;
  } = $props();
</script>

{#each Array(Math.max(1, examples.length)) as _, index (index)}
  <div class="meaning-fields">
    <label class="field">
      {index === 0 ? "Example" : `Example ${index + 1}`}
      <textarea rows="1" maxlength="8000" {disabled} bind:value={examples[index]}></textarea>
    </label>
    {#if index === 0}{@render exampleNote?.()}{/if}
  </div>
{/each}
<div class="actions">
  {#if examples.length && examples.length < exampleLimit}
    <button type="button" {disabled} onclick={() => examples.push("")}>Add example</button>
  {/if}
  {#if examples.length > 1}
    <button type="button" {disabled} onclick={() => examples.pop()}>Remove last example</button>
  {/if}
</div>
