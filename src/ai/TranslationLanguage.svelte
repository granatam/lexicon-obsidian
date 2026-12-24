<script lang="ts">
  import { translationLanguages } from "../languages";

  let {
    value,
    disabled = false,
    autofocus = false,
    change,
  }: {
    value: string;
    disabled?: boolean;
    autofocus?: boolean;
    change: (value: string) => void;
  } = $props();
</script>

<label class="field">
  Translate into
  <select
    {value}
    {disabled}
    data-dialog-focus={autofocus ? "" : undefined}
    onchange={(event) => change(event.currentTarget.value)}
  >
    <option value="" disabled>Choose a language</option>
    {#each translationLanguages as { code, name, flag } (code)}
      <option value={code}>{flag} {name}</option>
    {/each}
  </select>
</label>
