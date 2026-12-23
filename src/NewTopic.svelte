<script lang="ts">
  let {
    name = $bindable(""),
    language,
    saving,
    cancel,
    create,
  }: {
    name?: string;
    language: string;
    saving: boolean;
    cancel: () => void;
    create: () => void;
  } = $props();
</script>

<form
  class="stack editor"
  onsubmit={(e) => {
    e.preventDefault();
    if (!saving && name.trim()) create();
  }}
>
  <p>{language}</p>
  <label class="field">
    Topic name
    <input bind:value={name} maxlength="160" required disabled={saving} data-dialog-focus />
  </label>
  <div class="actions editor-footer">
    <button type="button" disabled={saving} onclick={cancel}>Cancel</button>
    <button class="primary" disabled={saving || !name.trim()}>
      {saving ? "Saving…" : "Create topic"}
    </button>
  </div>
</form>
