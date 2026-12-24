<script lang="ts">
  import { tick, untrack } from "svelte";
  import { proficiencyFor, type Level } from "../languages";
  import type { Suggestion } from "../meanings";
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
  import ProficiencyLevel from "./ProficiencyLevel.svelte";
  import SuggestionReview from "./SuggestionReview.svelte";
  import TranslationLanguage from "./TranslationLanguage.svelte";

  const defaultQuantity = topicWordPresets[0];
  const quantities = [...topicWordPresets, "Custom"] as const;

  let {
    context,
    translationLanguage,
    chooseTranslation,
    provider,
    unavailable,
    vocabulary,
    saving,
    dirty = $bindable(false),
    persist,
    cancelSetup,
    close,
  }: {
    context: Omit<VocabularyContext, "translationLanguage">;
    translationLanguage: string;
    chooseTranslation: (value: string) => void;
    provider?: VocabularyProvider;
    unavailable?: string;
    vocabulary: readonly Suggestion[];
    saving: boolean;
    dirty?: boolean;
    persist: (selection: Suggestion[]) => Promise<string | undefined>;
    cancelSetup: () => void;
    close: () => void;
  } = $props();

  const initialLevel = untrack(() =>
    proficiencyFor(context.language).levels.find((choice) => choice === context.level),
  );
  let level = $state<Level | undefined>(initialLevel);
  let quantity = $state<(typeof quantities)[number]>(defaultQuantity);
  let customCount = $state<number | undefined>(defaultQuantity);
  let count = $derived(quantity === "Custom" ? customCount : quantity);
  let examples = $state(true);
  let additionalInstructions = $state("");
  let options = $derived({
    ...context,
    translationLanguage,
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
      level !== initialLevel ||
      quantity !== defaultQuantity ||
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

{#snippet usage()}
  <p class="caption">
    Using ChatGPT plan · <a
      href="https://chatgpt.com/settings/usage"
      target="_blank"
      rel="noopener noreferrer"
    >
      Manage usage
    </a>
  </p>
{/snippet}

<div class="meaning-fields">
  {#if unavailable || !provider}
    <p>{unavailable ?? "Connect ChatGPT in Lexicon settings to generate words."}</p>
    <div class="actions dialog-footer">
      <button onclick={close}>Cancel</button>
    </div>
  {:else}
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
      {@render usage()}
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
          language={context.language}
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
        class="stack editor generation-options"
        onsubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <TranslationLanguage
          value={translationLanguage}
          disabled={$request}
          autofocus
          change={chooseTranslation}
        />
        <ProficiencyLevel
          language={context.language}
          bind:value={level}
          disabled={$request}
          emptyLabel="Any level"
        />
        <fieldset class="choice-group" disabled={$request}>
          <legend>Quantity</legend>
          <div class="segments quantity-options">
            {#each quantities as value (value)}
              <label class="mode-choice">
                <span>{value}</span>
                <input type="radio" name="generation-quantity" {value} bind:group={quantity} />
              </label>
            {/each}
          </div>
          {#if quantity === "Custom"}
            <label class="field custom-quantity">
              Number of words
              <input type="number" min="1" max={maxTopicCount} required bind:value={customCount} />
            </label>
          {/if}
        </fieldset>
        <label class="delete-confirmation">
          <input type="checkbox" bind:checked={examples} disabled={$request} />
          <span>Include examples</span>
        </label>
        <label class="field">
          Additional instructions (optional)
          <textarea
            rows="2"
            maxlength={maxTopicInstructions}
            bind:value={additionalInstructions}
            disabled={$request}
            placeholder="Prioritize everyday vocabulary."></textarea>
        </label>
        {@render usage()}
        <div class="actions dialog-footer">
          <button type="button" onclick={cancelSetup}>Cancel</button>
          <button class="primary" disabled={$request || !validTopicOptions(options)}>
            Generate {count ?? ""}
            {count === 1 ? "word" : "words"}
          </button>
        </div>
      </form>
    {/if}
  {/if}
</div>
