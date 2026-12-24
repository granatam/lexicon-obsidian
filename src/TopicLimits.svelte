<script lang="ts">
  import { untrack } from "svelte";
  import { validLimit, type Deck, type DeckLimits, type Profile, type TopicLimit } from "./codec";

  let {
    topic,
    defaults,
    busy,
    dirty = $bindable(false),
    cancel,
    persist,
  }: {
    topic: Deck;
    defaults: Profile;
    busy: boolean;
    dirty?: boolean;
    cancel: () => void;
    persist: (limits: DeckLimits) => void;
  } = $props();

  const fields = [
    { key: "newPerDay", label: "New words per day" },
    { key: "reviewPerDay", label: "Practice answers per day" },
  ] as const;
  type DraftLimit = { mode: "default" | "unlimited" | "custom"; value: number | undefined };

  function draftLimit(limit: TopicLimit | undefined, fallback: number | undefined): DraftLimit {
    return {
      mode: limit === undefined ? "default" : limit === "unlimited" ? "unlimited" : "custom",
      value: typeof limit === "number" ? limit : fallback,
    };
  }

  const draft = $state(
    untrack(() => ({
      newPerDay: draftLimit(topic.limits.newPerDay, defaults.newPerDay),
      reviewPerDay: draftLimit(topic.limits.reviewPerDay, defaults.reviewPerDay),
    })),
  );
  const invalid = $derived(
    fields.some(({ key }) => draft[key].mode === "custom" && !validLimit(draft[key].value)),
  );

  function selected({ mode, value }: DraftLimit): TopicLimit | undefined {
    if (mode === "custom") return value;
    return mode === "unlimited" ? "unlimited" : undefined;
  }

  $effect(() => {
    dirty = invalid || fields.some(({ key }) => selected(draft[key]) !== topic.limits[key]);
  });
</script>

<form
  class="stack editor topic-limits"
  onsubmit={(event) => {
    event.preventDefault();
    if (!busy && !invalid)
      persist({ newPerDay: selected(draft.newPerDay), reviewPerDay: selected(draft.reviewPerDay) });
  }}
>
  <p>{topic.name}</p>
  {#each fields as { key, label } (key)}
    <div class="topic-limit">
      <label class="field">
        {label}
        <select bind:value={draft[key].mode} disabled={busy}>
          <option value="default">Default ({defaults[key] ?? "unlimited"})</option>
          <option value="unlimited">Unlimited</option>
          <option value="custom">Custom</option>
        </select>
      </label>
      {#if draft[key].mode === "custom"}
        <label class="field">
          Daily limit
          <input
            type="number"
            min="0"
            max={Number.MAX_SAFE_INTEGER}
            required
            bind:value={draft[key].value}
            disabled={busy}
            aria-label={`Custom ${label.toLowerCase()}`}
          />
        </label>
      {/if}
    </div>
  {/each}
  <p class="caption">Use 0 to pause. Practice counts after the first answer.</p>
  <div class="actions dialog-footer">
    <button type="button" disabled={busy} onclick={cancel}>Cancel</button>
    <button class="primary" disabled={busy || invalid}>{busy ? "Saving…" : "Save limits"}</button>
  </div>
</form>
