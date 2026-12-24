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
  type DraftLimit = {
    mode: "default" | "unlimited" | "custom" | "paused";
    value: number | undefined;
  };

  function draftLimit(limit: TopicLimit | undefined, fallback: number | undefined): DraftLimit {
    const value = fallback === 0 ? undefined : fallback;
    if (limit === undefined) return { mode: "default", value };
    if (limit === "unlimited") return { mode: "unlimited", value };
    if (limit === 0) return { mode: "paused", value };
    return { mode: "custom", value: limit };
  }

  const draft = $state(
    untrack(() => ({
      newPerDay: draftLimit(topic.limits.newPerDay, defaults.newPerDay),
      reviewPerDay: draftLimit(topic.limits.reviewPerDay, defaults.reviewPerDay),
    })),
  );
  const invalid = $derived(
    fields.some(({ key }) => {
      const { mode, value } = draft[key];
      return mode === "custom" && (!validLimit(value) || value === 0);
    }),
  );

  function selected({ mode, value }: DraftLimit): TopicLimit | undefined {
    if (mode === "custom") return value;
    if (mode === "paused") return 0;
    if (mode === "unlimited") return "unlimited";
    return undefined;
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
          <option value="default">Default ({defaults[key] ?? "Unlimited"})</option>
          <option value="unlimited">Unlimited</option>
          <option value="custom">Custom</option>
          <option value="paused">Paused</option>
        </select>
      </label>
      {#if draft[key].mode === "custom"}
        <label class="field">
          Daily limit
          <input
            type="number"
            min="1"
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
  <p class="caption">The first answer counts as a new word. Later answers count as practice.</p>
  <div class="actions dialog-footer">
    <button type="button" disabled={busy} onclick={cancel}>Cancel</button>
    <button class="primary" disabled={busy || invalid}>{busy ? "Saving…" : "Save limits"}</button>
  </div>
</form>
