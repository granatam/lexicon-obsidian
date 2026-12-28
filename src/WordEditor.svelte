<script lang="ts">
  import { getContext, mount, onMount, tick, unmount, untrack } from "svelte";
  import { draftContent, type Card, type CardContent, type Deck } from "./codec";
  import {
    completeMeaning,
    exampleLimit,
    meaningLimit,
    normalizeVocabulary,
    sameMeaning,
    translationLimit,
    type Meaning,
    type Suggestion,
  } from "./meanings";
  import type { desktopChatGPT } from "./ai/desktop";
  import { autocomplete } from "./ai/generation";
  import { vocabularyRequest } from "./ai/vocabulary-request";
  import AiSettings from "./ai/AiSettings.svelte";
  import DialogContent, { dialogFooter } from "./DialogContent.svelte";
  import MeaningTranslations from "./ai/MeaningTranslations.svelte";
  import MeaningExamples from "./ai/MeaningExamples.svelte";
  import MeaningDetails from "./ai/MeaningDetails.svelte";
  import SuggestionReview from "./ai/SuggestionReview.svelte";
  import TranslationLanguage from "./ai/TranslationLanguage.svelte";
  import Icon from "./Icon.svelte";
  let {
    discard,
    editing,
    topic,
    language,
    languageName,
    translationLanguage,
    chooseTranslation,
    chatGPT,
    aiConnected = $bindable(),
    busy,
    id,
    persist,
    cancel,
    remove,
    deleting,
  }: {
    discard: boolean;
    editing?: Card;
    topic?: Deck;
    language: string;
    languageName: string;
    translationLanguage: string;
    chooseTranslation: (value: string) => void;
    chatGPT: ReturnType<typeof desktopChatGPT>;
    aiConnected: boolean;
    busy: boolean;
    id: () => string;
    persist: (content: CardContent) => void;
    cancel: () => void;
    remove: (card: Card, trigger: HTMLElement) => void;
    deleting: boolean;
  } = $props();
  const formId = $props.id();
  const footer = getContext<HTMLElement>(dialogFooter);
  onMount(() => {
    const actions = mount(DialogContent, { target: footer, props: { children: Actions } });
    return () => void unmount(actions);
  });

  const blankMeaning = (): Meaning => ({ id: id(), translations: [""], examples: [] });
  const draft = $state(
    untrack(() => ({
      front: editing?.front ?? "",
      hint: editing?.hint ?? "",
      exampleTranslation: editing?.exampleTranslation ?? "",
      meanings: editing ? $state.snapshot(editing.meanings) : [blankMeaning()],
    })),
  );
  const original = JSON.stringify(draft);
  const studyLanguage = $derived(topic?.studyLanguage ?? language);
  const hasExamples = () =>
    !!(
      draft.hint.trim() ||
      draft.exampleTranslation.trim() ||
      draft.meanings.some((m) => m.examples.some((example) => example.trim()))
    );
  const hasDetails = () => draft.meanings.some((m) => m.context?.trim() || m.level);
  let examplesOpen = $state(untrack(hasExamples));
  let detailsOpen = $state(untrack(hasDetails));
  let reviewTitle = $state<HTMLElement>();
  let connectTitle = $state<HTMLElement>();
  let fillButton = $state<HTMLButtonElement>();
  export function hasChanges() {
    return !!aiReview || JSON.stringify(draft) !== original;
  }
  let back = $derived(draft.meanings[0]?.translations[0] ?? "");
  let connectPanel = $state(false);
  let pendingRemoval = $state("");
  let aiReview = $state.raw<Suggestion[]>();
  let aiError = $state("");
  let aiNotice = $state("");
  const request = vocabularyRequest((message) => (aiError = message));
  let valid = $derived(!!topic && !!draft.front.trim() && draft.meanings.every(completeMeaning));
  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!valid || $request || busy) return;
    persist(draftContent(draft, editing));
  }
  async function generateAutocomplete() {
    const provider = chatGPT;
    if (!provider) return;
    if (!aiConnected || !language) {
      connectPanel = true;
      await tick();
      connectTitle?.focus();
      return;
    }
    if (!topic || !translationLanguage || $request) return;
    aiNotice = "";
    const fromWord = !!draft.front.trim();
    const suggestions = await request.run((signal) =>
      autocomplete(
        provider,
        {
          direction: fromWord ? "word" : "translation",
          term: fromWord ? draft.front : back,
          meaning: fromWord ? back.trim() || undefined : undefined,
          language: studyLanguage,
          translationLanguage,
          topic: topic.name,
          level: topic.level,
        },
        signal,
      ),
    );
    if (suggestions) {
      aiReview = suggestions;
      await tick();
      reviewTitle?.focus();
    }
  }
  async function returnToDraft() {
    connectPanel = false;
    aiReview = undefined;
    aiError = "";
    await tick();
    fillButton?.focus();
  }
  function saveSuggestions(selected: Suggestion[]) {
    // Validate the entire selection before applying any changes to the draft.
    const meanings = $state.snapshot(draft.meanings);
    for (const { word, translations, examples, context, level } of selected) {
      const content = { translations, examples, context, level };
      if (draft.front.trim() && normalizeVocabulary(draft.front) !== normalizeVocabulary(word)) {
        aiError = "The word changed. Dismiss this preview and try again.";
        return;
      }
      const target =
        meanings.find((m) => sameMeaning(m, content)) ??
        meanings.find((m) => !m.translations.some((t) => t.trim()));
      if (!target) meanings.push({ ...content, id: id() });
      else {
        for (const key of ["translations", "examples"] as const) {
          const unique = new Set(target[key].map(normalizeVocabulary));
          target[key] = target[key].filter((t) => t.trim());
          for (const value of content[key])
            if (!unique.has(normalizeVocabulary(value))) target[key].push(value);
        }
        target.context ||= content.context;
        target.level ??= content.level;
      }
      if (
        meanings.length > meaningLimit ||
        meanings.some(
          (m) => m.translations.length > translationLimit || m.examples.length > exampleLimit,
        )
      ) {
        aiError = "Too many meanings, synonyms or examples. Select fewer suggestions.";
        return;
      }
    }
    const first = selected[0];
    if (!draft.front.trim()) draft.front = first.word;
    if (sameMeaning(meanings[0], first)) {
      if (!draft.hint.trim()) draft.hint = first.hint ?? "";
      if (!draft.exampleTranslation.trim() && meanings[0].examples[0] === first.examples[0])
        draft.exampleTranslation = first.exampleTranslation ?? "";
    }
    draft.meanings = meanings;
    examplesOpen ||= hasExamples();
    detailsOpen ||= hasDetails();
    void returnToDraft();
    aiNotice = "Suggestions applied to draft. Review before saving.";
  }
</script>

{#if !deleting}
  {#if aiReview}
    <h3 bind:this={reviewTitle} class="ai-review-title" tabindex="-1" data-dialog-focus>
      Review suggestions
    </h3>
    <p class="caption">
      Choose {draft.front.trim() ? "meanings" : "one word"}. Matching translations add synonyms and
      examples. Existing values are kept. Hints and example translations apply to the first meaning
      only.
    </p>
    {#if aiError}<p role="alert">{aiError}</p>{/if}
    <SuggestionReview
      suggestions={aiReview}
      language={studyLanguage}
      draft
      chooseWord={!draft.front.trim()}
      disabled={busy}
      saving={busy}
      onCancel={returnToDraft}
      onConfirm={saveSuggestions}
    />
  {:else if connectPanel && chatGPT}
    <h3 bind:this={connectTitle} class="word-ai-connection" tabindex="-1">Fill with AI</h3>
    {#if !language}
      <p>AI suggestions are unavailable for unassigned topics.</p>
    {:else}
      <AiSettings
        provider={chatGPT}
        changed={(value) => (aiConnected = value)}
        welcome={() => (aiNotice = "ChatGPT connected.")}
      />
    {/if}
    <button class="quiet" onclick={returnToDraft}>Back to draft</button>
  {:else}
    <form id={formId} class="stack editor word-editor" onsubmit={submit}>
      <p class="caption">{languageName} · {topic?.name}</p>
      <label class="field">
        Word or phrase
        <textarea
          bind:value={draft.front}
          rows="1"
          maxlength="8000"
          required
          disabled={busy}
          data-dialog-focus></textarea>
      </label>
      {#snippet exampleNote()}
        <label class="field">
          Example translation or note<textarea
            bind:value={draft.exampleTranslation}
            rows="1"
            maxlength="8000"
            disabled={busy}></textarea>
        </label>
      {/snippet}
      {#each draft.meanings as meaning, index (meaning.id)}
        <fieldset class={["meaning-fields", { "single-meaning": draft.meanings.length === 1 }]}>
          {#if draft.meanings.length > 1}<legend>Meaning {index + 1}</legend>{/if}
          <MeaningTranslations
            label="Meaning or translation"
            bind:translations={meaning.translations}
            disabled={busy}
          />
          {#if draft.meanings.length > 1}
            {#if pendingRemoval === meaning.id}
              <div class="actions">
                <button type="button" onclick={() => (pendingRemoval = "")}> Keep meaning </button>
                <button
                  type="button"
                  class="delete-link"
                  onclick={() => {
                    draft.meanings.splice(index, 1);
                    pendingRemoval = "";
                  }}
                >
                  Confirm removal
                </button>
              </div>
            {:else}
              <button
                type="button"
                class="quiet"
                disabled={busy}
                onclick={() => (pendingRemoval = meaning.id)}
              >
                Remove meaning
              </button>
            {/if}
          {/if}
        </fieldset>
      {/each}
      {#if chatGPT && language}
        <TranslationLanguage
          value={translationLanguage}
          disabled={busy || $request}
          change={chooseTranslation}
        />
      {/if}
      <div class="toolbar word-actions">
        <button
          type="button"
          class="quiet"
          disabled={busy || draft.meanings.length >= meaningLimit}
          onclick={() => draft.meanings.push(blankMeaning())}
        >
          <Icon name="add" />Add meaning
        </button>
        {#if chatGPT}
          <button
            bind:this={fillButton}
            type="button"
            class="ai-fill"
            disabled={busy ||
              $request ||
              (!draft.front.trim() && !back.trim()) ||
              (aiConnected && !!language && !translationLanguage)}
            onclick={generateAutocomplete}
          >
            <Icon name="sparkles" />Fill with AI
          </button>
        {/if}
      </div>
      {#if $request}
        <div class="actions">
          <span role="status">Generating suggestions…</span><button
            type="button"
            onclick={request.cancel}
          >
            Cancel generation
          </button>
        </div>
      {/if}
      {#if aiError}<p role="alert">{aiError}</p>{/if}
      {#if aiNotice}<p role="status">{aiNotice}</p>{/if}
      <details class="word-options" bind:open={examplesOpen}>
        <summary><Icon name="chevron" />Examples and hints</summary>
        <div class="meaning-fields">
          {#each draft.meanings as meaning, index (meaning.id)}
            <fieldset class={["meaning-fields", { "single-meaning": draft.meanings.length === 1 }]}>
              {#if draft.meanings.length > 1}<legend>Meaning {index + 1} examples</legend>{/if}
              <MeaningExamples
                bind:examples={meaning.examples}
                exampleNote={index === 0 ? exampleNote : undefined}
                disabled={busy}
              />
            </fieldset>
          {/each}
          <label class="field">
            Hint<textarea rows="1" bind:value={draft.hint} maxlength="8000" disabled={busy}
            ></textarea>
          </label>
        </div>
      </details>
      <details class="word-options" bind:open={detailsOpen}>
        <summary><Icon name="chevron" />Additional details</summary>
        <div class="meaning-fields">
          {#each draft.meanings as meaning, index (meaning.id)}
            <fieldset class={["meaning-fields", { "single-meaning": draft.meanings.length === 1 }]}>
              {#if draft.meanings.length > 1}<legend>Meaning {index + 1} details</legend>{/if}
              <MeaningDetails
                bind:meaning={draft.meanings[index]}
                language={studyLanguage}
                disabled={busy}
              />
            </fieldset>
          {/each}
        </div>
      </details>
    </form>
  {/if}
{/if}

{#snippet Actions()}
  {#if !discard && !deleting && !aiReview && !(connectPanel && chatGPT)}
    <div class="toolbar editor">
      {#if editing}
        {const card = $derived(editing)}
        <button
          type="button"
          class="quiet delete-link"
          disabled={busy}
          onclick={(e) => remove(card, e.currentTarget)}
        >
          Delete
        </button>
      {/if}
      <div class="actions">
        <button type="button" disabled={busy} onclick={cancel}>Cancel</button>
        <button type="submit" form={formId} class="primary" disabled={busy || $request || !valid}>
          {busy ? "Saving…" : editing ? "Save changes" : "Add word"}
        </button>
      </div>
    </div>
  {/if}
{/snippet}
