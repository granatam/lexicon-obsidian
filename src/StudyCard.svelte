<script lang="ts">
  import type { Library } from "./library";
  import { ratings, type Grade } from "./scheduler";
  import type { Review } from "./codec";
  import {
    acceptedAnswers,
    answerHint,
    matchesAnswer,
    translationPrompt,
    type SessionEntry,
    type Answer,
  } from "./study-session";
  import { duration } from "./format";
  import { markdownPreview } from "./card-markdown";
  import CardMarkdown from "./CardMarkdown.svelte";
  import MeaningSummary from "./MeaningSummary.svelte";
  let {
    entry,
    lib,
    typing,
    answer = $bindable(),
    pending,
    busy,
    previewing,
    reveal,
    rate,
  }: {
    entry: SessionEntry;
    lib: Library;
    typing: boolean;
    answer: Answer;
    pending?: Review;
    busy: boolean;
    previewing: boolean;
    reveal: (keyboard: boolean) => void;
    rate: (grade: Grade) => void;
  } = $props();
  let current = $derived(entry.item);
  let reversed = $derived(entry.direction === "reverse");
  let typedInput = $state<HTMLInputElement>();
  const inputId = $props.id();
  const labels = {
    again: "Again",
    hard: "Hard",
    good: "Good",
    easy: "Easy",
  };
  const ratingHelp: Record<Grade, string> = {
    again: "I didn’t remember",
    hard: "I remembered with difficulty",
    good: "I remembered",
    easy: "I remembered easily",
  };
  let accepted = $derived.by(() => {
    const card = current.card;
    const currentLanguage = lib.study.get(card.deck)?.deck.language;
    const peers = reversed
      ? lib.items
          .filter((item) => lib.study.get(item.card.deck)?.deck.language === currentLanguage)
          .map((item) => item.card)
      : [];
    return acceptedAnswers(card, entry.direction, peers);
  });
  let hint = $derived(answerHint(accepted[0] ?? "", reversed ? undefined : current.card.hint));
  let exactMatch = $derived(matchesAnswer(answer.typed, accepted));
</script>

<p class="caption study-label">
  {typing ? "Type answer" : "Flashcards"} · {reversed ? "Meaning → Word" : "Word → Meaning"}
</p>
<div class="study-body">
  {#key current.card.id}
    <div class="study">
      <p class="study-instruction caption">
        {reversed ? "Recall the word" : "Recall the meaning"}
      </p>
      <div class="study-prompt" role="heading" aria-level="1" tabindex="-1">
        <CardMarkdown source={reversed ? translationPrompt(current.card) : current.card.front} />
      </div>
      {#if typing && !answer.intervals.length}
        <form
          id={inputId}
          class="study-input"
          onsubmit={(e) => {
            e.preventDefault();
            void reveal(true);
          }}
        >
          <input
            class="typed-answer"
            bind:this={typedInput}
            aria-label="Your answer"
            placeholder="Type your answer…"
            autocomplete="off"
            spellcheck={false}
            bind:value={answer.typed}
          />
        </form>
      {/if}
      {#if hint && !answer.intervals.length}
        <div class="hint-area">
          <p class="hint-box">{answer.hinted ? `Hint: ${hint}` : ""}</p>
          <button
            class="quiet"
            type="button"
            aria-expanded={answer.hinted}
            onclick={(event) => {
              answer.hinted = !answer.hinted;
              if (typing) typedInput?.focus({ preventScroll: true });
              else event.currentTarget.focus({ preventScroll: true });
            }}
          >
            {answer.hinted ? "Hide hint" : "Show hint"}
          </button>
        </div>
      {/if}
      {#if answer.intervals.length}
        <div class="study-answer" role="group" aria-label="Answer" tabindex="-1">
          {#if typing}
            <p class="caption your-answer">Your answer: {answer.typed.trim() || "—"}</p>
            {#if answer.typed.trim()}
              <p class={exactMatch ? "exact-match" : "mismatch"} role="status">
                {exactMatch ? "Exact match" : "No exact match · Rate your answer"}
              </p>
            {/if}
            <p class="caption">Expected answer</p>
          {/if}
          <div class="expected-answer">
            {#if !reversed && current.card.structured}
              {current.card.meanings
                .map((meaning) => meaning.translations.map(markdownPreview).join(", "))
                .join(" · ")}
            {:else}
              <CardMarkdown source={reversed ? current.card.front : current.card.back} />
            {/if}
          </div>
          {#if reversed && new Set(accepted).size > 1}
            <p class="caption">
              Also accepted: {[...new Set(accepted.slice(1))]
                .filter((value) => value !== accepted[0])
                .join(", ")}
            </p>
          {/if}
          {#if answer.hinted && hint}<p class="caption">Hint: {hint}</p>{/if}
          {#if current.card.structured}
            <div class="entry-example"><MeaningSummary meanings={current.card.meanings} /></div>
          {/if}
          {#if (!current.card.structured && current.card.example) || current.card.exampleTranslation}
            <div class="entry-example">
              {#if !current.card.structured && current.card.example}<CardMarkdown
                  source={current.card.example}
                />{/if}
              {#if current.card.exampleTranslation}<CardMarkdown
                  source={current.card.exampleTranslation}
                />{/if}
            </div>
          {/if}
        </div>
      {/if}
    </div>
  {/key}
  <div class="review-controls">
    {#if pending}
      <button class="primary retry" disabled={busy} onclick={() => pending && rate(pending.rating)}>
        {busy ? "Saving…" : "Retry"} · {labels[pending.rating]}
      </button>
    {:else if answer.intervals.length}
      <div class="grades">
        {#each ratings as grade, i}
          <button
            disabled={busy}
            data-grade={grade}
            aria-keyshortcuts={`${i + 1}`}
            title={ratingHelp[grade]}
            onclick={() => rate(grade)}
          >
            <span class="grade-label">{labels[grade]}</span>
            <small>≈ {duration(answer.intervals[i])}</small>
            <kbd aria-hidden="true">{i + 1}</kbd>
          </button>
        {/each}
      </div>
    {:else}
      <div class="answer-tools">
        {#if typing}
          <button class="primary reveal" type="submit" form={inputId} disabled={previewing || busy}>
            Check answer <kbd aria-hidden="true">↵</kbd>
          </button>
        {:else}
          <button
            class="primary reveal"
            disabled={previewing || busy}
            aria-keyshortcuts="Space"
            onclick={(event) => reveal(event.detail === 0)}
          >
            {previewing ? "Preparing answer…" : "Reveal answer"}
            <kbd aria-hidden="true">␣</kbd>
          </button>
        {/if}
      </div>
    {/if}
  </div>
</div>
