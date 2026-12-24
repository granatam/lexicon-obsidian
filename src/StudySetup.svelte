<script lang="ts">
  import { untrack } from "svelte";
  import { sessionSizes, initialWords, type SessionOptions } from "./study-session";
  import { studyItems, type StudyQueue } from "./library";
  import Icon from "./Icon.svelte";
  import { number, wordCount } from "./format";
  let {
    context,
    queue,
    initial,
    busy,
    cancel,
    start,
  }: {
    context: string;
    queue: StudyQueue;
    initial: SessionOptions;
    busy: boolean;
    cancel: () => void;
    start: (options: SessionOptions) => void;
  } = $props();
  const libraryTitle = $props.id();
  let choices = $state(untrack(() => ({ ...initial })));
  let size = $derived(initialWords(queue, choices).length);
  const modeChoices = [
    {
      value: "flashcards",
      label: "Flashcards",
      description: "Recall mentally, then reveal the answer.",
    },
    {
      value: "type",
      label: "Type answer",
      description: "Enter your answer before revealing the card.",
    },
  ] as const;
  const directionChoices = [
    {
      value: "forward",
      label: "Word → Meaning",
      description: "Recall the meaning or definition.",
    },
    {
      value: "reverse",
      label: "Meaning → Word",
      description: "Recall the original word or phrase.",
    },
    { value: "mixed", label: "Mixed", description: "Randomly choose a direction for each card." },
  ] as const;
  const vocabularyChoices = [
    { value: "scheduled", label: "To practice" },
    { value: "new", label: "New words" },
    { value: "all", label: "Practice and new words" },
  ] as const;
</script>

<form
  class="study-setup"
  onsubmit={(e) => {
    e.preventDefault();
    if (!busy && size > 0) start($state.snapshot(choices));
  }}
>
  <p class="caption">{context}</p>
  <fieldset class="choice-group" disabled={busy}>
    <legend>Mode</legend>
    <div class="segments">
      {#each modeChoices as { value, label, description } (value)}
        <label class="mode-choice" title={description}>
          <span>{label}</span>
          <input
            type="radio"
            name={`${libraryTitle}-mode`}
            {value}
            aria-label={label}
            bind:group={choices.mode}
          />
        </label>
      {/each}
    </div>
  </fieldset>
  <fieldset class="choice-group" disabled={busy}>
    <legend>Direction</legend>
    <div class="segments direction-options">
      {#each directionChoices as { value, label, description } (value)}
        <label class="mode-choice" title={description}>
          <span>{label}</span>
          <Icon name="check" />
          <input
            type="radio"
            name={`${libraryTitle}-direction`}
            {value}
            aria-label={label}
            bind:group={choices.direction}
          />
        </label>
      {/each}
    </div>
  </fieldset>
  <fieldset class="choice-group" disabled={busy}>
    <legend>Vocabulary</legend>
    <div class="vocabulary-options">
      {#each vocabularyChoices as { value, label } (value)}
        <label class="mode-choice">
          <span>{label}</span>
          <small id={`${libraryTitle}-${value}`}>
            {number.format(studyItems(queue, value).length)}
          </small>
          <Icon name="check" />
          <input
            type="radio"
            name={`${libraryTitle}-vocabulary`}
            {value}
            aria-label={label}
            aria-describedby={`${libraryTitle}-${value}`}
            bind:group={choices.vocabulary}
          />
        </label>
      {/each}
    </div>
  </fieldset>
  <fieldset class="choice-group" disabled={busy}>
    <legend>Session size</legend>
    <div class="segments">
      {#each sessionSizes as value (value)}
        <label class="mode-choice">
          <span>{value}</span><input
            type="radio"
            name={`${libraryTitle}-size`}
            {value}
            bind:group={choices.size}
          />
        </label>
      {/each}
    </div>
  </fieldset>
  <div class="actions editor-footer">
    <button type="button" disabled={busy} onclick={cancel}>Cancel</button>
    <button class="primary setup-start" disabled={busy || !size}>
      Study {wordCount(size)}
    </button>
  </div>
</form>
