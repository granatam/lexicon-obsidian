<script lang="ts">
  import Icon from "../Icon.svelte";
  import { translationLimit } from "../meanings";

  let {
    translations = $bindable(),
    label = "Translation",
    disabled,
  }: { translations: string[]; label?: string; disabled: boolean } = $props();
</script>

{#each translations as _, index (index)}
  <label class="field">
    {index === 0 ? label : `Synonym ${index}`}
    <textarea
      rows="1"
      required={index === 0}
      maxlength="8000"
      {disabled}
      bind:value={translations[index]}></textarea>
  </label>
{/each}
<div class="actions">
  {#if translations.length < translationLimit}
    <button type="button" class="quiet" {disabled} onclick={() => translations.push("")}>
      <Icon name="add" />Add synonym
    </button>
  {/if}
  {#if translations.length > 1}
    <button type="button" {disabled} onclick={() => translations.pop()}>Remove last synonym</button>
  {/if}
</div>
