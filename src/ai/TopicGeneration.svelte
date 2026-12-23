<script lang="ts">
  import { tick, untrack } from "svelte";
  import { levels, type Level, type Suggestion } from "../meanings";
  import { vocabularyRequest } from "./vocabulary-request";
  import type { VocabularyProvider } from "./chatgpt-provider";
  import {
    generateTopic,
    maxTopicCount,
    maxTopicInstructions,
    topicWordPresets,
    validTopicOptions,
    type TopicResult,
    type VocabularyContext,
  } from "./generation";
  import SuggestionReview from "./SuggestionReview.svelte";

  let {
    context,
    languageName,
    provider,
    unavailable,
    vocabulary,
    saving,
    dirty = $bindable(false),
    persist,
    close,
  }: {
    context: VocabularyContext;
    languageName: string;
    provider?: VocabularyProvider;
    unavailable?: string;
    vocabulary: readonly Suggestion[];
    saving: boolean;
    dirty?: boolean;
    persist: (selection: Suggestion[]) => Promise<string | undefined>;
    close: () => void;
  } = $props();

  const defaults = untrack(() => ({
    translationLanguage: context.translationLanguage,
    level: context.level ?? levels[0],
  }));
  let translationLanguage = $state(defaults.translationLanguage);
  let level = $state<Level>(defaults.level);
  let count = $state<number | undefined>(10);
  let examples = $state(true);
  let additionalInstructions = $state("");
  let options = $derived({
    ...context,
    translationLanguage: translationLanguage.trim(),
    level,
    count: count ?? 0,
    examples,
    additionalInstructions: additionalInstructions.trim(),
  });
  let result = $state.raw<TopicResult>();
  let available = $state(0);
  let notice = $state("");
  const request = vocabularyRequest((message) => (notice = message));
  let saveError = $state("");
  let reviewTitle = $state<HTMLElement>();

  $effect(() => {
    dirty =
      !!result ||
      translationLanguage !== defaults.translationLanguage ||
      level !== defaults.level ||
      count !== 10 ||
      !examples ||
      !!additionalInstructions.trim();
  });

  function cancel() {
    request.cancel();
    notice = "Generation cancelled.";
  }

  async function generate() {
    const source = provider;
    if (!source || $request || !validTopicOptions(options)) return;
    const selected = $state.snapshot(options);
    saveError = "";
    available = 0;
    const generated = await request.run((signal) =>
      generateTopic(source, selected, vocabulary, signal, (completed) => (available = completed)),
    );
    if (!generated) return;
    if (generated.entries.length) {
      result = generated;
      await tick();
      reviewTitle?.focus();
    } else {
      notice = generated.issue ?? "ChatGPT returned no reviewable words. Try changing the options.";
    }
  }
</script>

<div class="meaning-fields">
  <p>
    <strong>{languageName} · {context.topic}</strong>{#if context.language !== languageName}
      <span class="caption">({context.language})</span>{/if}
  </p>
  {#if unavailable || !provider}
    <p>{unavailable ?? "Connect ChatGPT in Lexicon settings to generate vocabulary."}</p>
  {:else}
    <p class="caption">
      Using ChatGPT plan · <a
        href="https://chatgpt.com/settings/usage"
        target="_blank"
        rel="noopener noreferrer"
      >
        Manage usage
      </a>
    </p>
    {#if $request}
      <div class="actions">
        <p role="status">Generating… {available} of {count} words available</p>
        <button type="button" onclick={cancel}>Cancel generation</button>
      </div>
    {/if}
    {#if notice}<p role="status">{notice}</p>{/if}
    {#if saveError}<p role="alert">{saveError}</p>{/if}
    {#if result}
      <h3 bind:this={reviewTitle} tabindex="-1">Review generated vocabulary</h3>
      <p>{result.available} of {result.requested} requested words have new vocabulary.</p>
      {#if result.issue}<p role="status">{result.issue}</p>{/if}
      <div class="actions">
        <button
          type="button"
          disabled={saving || $request}
          onclick={() => {
            result = undefined;
            notice = saveError = "";
          }}
        >
          Change options
        </button>
      </div>
      {#key result}
        <SuggestionReview
          suggestions={result.entries}
          {vocabulary}
          disabled={saving || $request}
          {saving}
          onRegenerate={generate}
          onCancel={close}
          onConfirm={async (entries) => {
            saveError = "";
            saveError = (await persist(entries)) ?? "";
          }}
        />
      {/key}
    {:else}
      <form
        class="stack editor"
        onsubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <label class="field">
          Translation language
          <input
            required
            maxlength="128"
            bind:value={translationLanguage}
            disabled={$request}
            data-dialog-focus
          />
        </label>
        <label class="field">
          CEFR level
          <select bind:value={level} disabled={$request}>
            {#each levels as choice (choice)}<option value={choice}>{choice}</option>{/each}
          </select>
        </label>
        <label class="field">
          Number of words
          <input
            type="number"
            min="1"
            max={maxTopicCount}
            required
            bind:value={count}
            disabled={$request}
          />
        </label>
        <div class="actions word-count-presets" role="group" aria-label="Word count presets">
          {#each topicWordPresets as preset (preset)}
            <button
              type="button"
              aria-pressed={count === preset}
              disabled={$request}
              onclick={() => (count = preset)}
            >
              {preset}
            </button>
          {/each}
        </div>
        <label class="delete-confirmation">
          <input type="checkbox" bind:checked={examples} disabled={$request} />
          <span>Generate example sentences</span>
        </label>
        <label class="field">
          Additional instructions (optional)
          <textarea
            rows="3"
            maxlength={maxTopicInstructions}
            bind:value={additionalInstructions}
            disabled={$request}
            placeholder="Use European Spanish and prioritize everyday vocabulary."></textarea>
        </label>
        <button class="primary" disabled={$request || !validTopicOptions(options)}>
          Generate words
        </button>
      </form>
    {/if}
  {/if}
</div>
