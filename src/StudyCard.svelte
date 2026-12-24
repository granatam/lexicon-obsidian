<script lang="ts">
  import type { Library } from "./library";
  import { ratings, type Grade } from "./scheduler";
  import type { Review } from "./codec";
  import {
    acceptedAnswers,
    answerHint,
    matchingAnswer,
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
    reveal: () => void;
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
  let correctAnswer = $derived(typing ? matchingAnswer(answer.typed, accepted) : undefined);
  let alternateWords = $derived(reversed ? [...new Set(accepted)].slice(1) : []);
</script>

<p class="caption study-label">
  {typing ? "Type answer" : "Flashcards"} · {reversed ? "Meaning → Word" : "Word → Meaning"}
</p>
<div class="study-body">
  {#key current.card.id}
    <div class="study">
      <div class="study-prompt" role="heading" aria-level="1" tabindex="-1">
        <CardMarkdown source={reversed ? translationPrompt(current.card) : current.card.front} />
      </div>
      {#if typing && !answer.intervals.length}
        <form
          id={inputId}
          class="study-input"
          onsubmit={(e) => {
            e.preventDefault();
            reveal();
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
        <div
          class={["study-answer", { "flashcard-answer": !typing }]}
          role="group"
          aria-label="Answer"
          tabindex="-1"
        >
          {#if correctAnswer}
            <p class="caption correct" role="status">Correct</p>
            <div class="answer-value">{correctAnswer}</div>
          {:else}
            {#if typing}
              {#if answer.typed.trim()}
                <p class="caption mismatch" role="status">No exact match</p>
              {/if}
              <p class="caption">Your answer: {answer.typed.trim() || "—"}</p>
              <p class="caption">Expected answer</p>
            {/if}
            <div class="answer-value">
              {#if !reversed && current.card.structured}
                {current.card.meanings
                  .map((meaning) => meaning.translations.map(markdownPreview).join(", "))
                  .join(" · ")}
              {:else}
                <CardMarkdown source={reversed ? current.card.front : current.card.back} />
              {/if}
            </div>
            {#if alternateWords.length}
              <p class="caption">Also accepted: {alternateWords.join(", ")}</p>
            {/if}
          {/if}
          {#if answer.hinted && hint}<p class="caption">Hint: {hint}</p>{/if}
          <div class="entry-example">
            {#if current.card.structured}
              <MeaningSummary meanings={current.card.meanings} showTranslations={reversed} />
            {:else if current.card.example}
              <CardMarkdown source={current.card.example} />
            {/if}
            {#if current.card.exampleTranslation}
              <CardMarkdown source={current.card.exampleTranslation} />
            {/if}
          </div>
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
            type="button"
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
            onclick={reveal}
          >
            {previewing ? "Preparing answer…" : "Reveal answer"}
            <kbd aria-hidden="true">␣</kbd>
          </button>
        {/if}
      </div>
    {/if}
  </div>
</div>
