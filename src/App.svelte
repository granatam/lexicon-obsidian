<script lang="ts">
  import { onMount, tick } from "svelte";
  import { setTooltip, type App as ObsidianApp } from "obsidian";
  import {
    builtInLanguageCodes,
    languageDeletion,
    queue,
    same,
    scopedQueue,
    type Item,
    type Library,
    type LanguageDeletion,
    type Service,
    type StudyScope,
  } from "./library";
  import {
    Problem,
    languageTag,
    type Card,
    type CardDetails,
    type Deck,
    type Profile,
    type Review,
  } from "./codec";
  import { catalogByCode, searchLanguages } from "./languages";
  import { ratings, type Grade } from "./scheduler";
  import ActivityHeatmap from "./ActivityHeatmap.svelte";
  import CardMarkdown from "./CardMarkdown.svelte";
  import ContextMenu from "./ContextMenu.svelte";
  import { anchored } from "./popover";
  import Dialog from "./Dialog.svelte";
  import ProgressMeter from "./ProgressMeter.svelte";
  import {
    acceptedAnswers,
    answerHint,
    defaultSessionOptions,
    sessionSizes,
    initialWords,
    matchesAnswer,
    snapshotEntries,
    translationPrompt,
    type SessionEntry,
    type SessionOptions,
  } from "./study-session";
  import { markdownPreview } from "./card-markdown";
  import { localDay, studyActivityCounts, studyStreaks } from "./activity";
  import {
    dueStatuses,
    emptyFilters,
    indexVocabulary,
    learningStates,
    learningState,
    matchVocabulary,
    sortVocabulary,
    vocabularyPageSize,
    vocabularySorts,
    type VocabularyFilters,
  } from "./vocabulary";
  import {
    meaningLimit,
    normalizeVocabulary,
    sameMeaning,
    type Meaning,
    type Suggestion,
  } from "./meanings";
  import { autocomplete } from "./ai/generation";
  import { aiMessage } from "./ai/chatgpt-auth";
  import type { desktopChatGPT } from "./ai/desktop";
  import AiSettings from "./ai/AiSettings.svelte";
  import MeaningFields from "./ai/MeaningFields.svelte";
  import SuggestionReview from "./ai/SuggestionReview.svelte";
  import TopicGeneration from "./ai/TopicGeneration.svelte";
  interface Props {
    app: ObsidianApp;
    chatGPT: ReturnType<typeof desktopChatGPT>;
    service: Service;
    studyPreferences: {
      read: () => Promise<SessionOptions>;
      write: (options: SessionOptions) => Promise<void>;
    };
    target: HTMLElement;
  }

  let { app, chatGPT, service, studyPreferences, target }: Props = $props();
  const libraryTitle = $props.id();
  const sidebarId = `${libraryTitle}-sidebar`;
  const browseOptionsId = `${libraryTitle}-options`;
  const topicWordsId = `${libraryTitle}-words`;
  const sections = {
    home: "Home",
    catalog: "Add language",
    settings: "Settings",
  };
  const mobileSections = ["home", "catalog", "settings"] as const;
  type Section = keyof typeof sections | "language";
  type Workspace = {
    topic?: string;
    inspected?: string;
    query: string;
    search: string;
    filters: VocabularyFilters;
    sort: string;
    page: number;
    scroll: number;
  };
  const newWorkspace = (): Workspace => ({
    query: "",
    search: "",
    filters: { ...emptyFilters },
    sort: "front",
    page: 0,
    scroll: 0,
  });
  const unassigned = "";
  const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
  const labels = {
    again: "Again",
    hard: "Hard",
    good: "Good",
    easy: "Easy",
  };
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
      label: "Word to meaning",
      description: "Recall the meaning or definition.",
    },
    {
      value: "reverse",
      label: "Meaning to word",
      description: "Recall the original word or phrase.",
    },
    { value: "mixed", label: "Mixed", description: "Randomly choose a direction for each card." },
  ] as const;
  const ratingHelp: Record<Grade, string> = {
    again: "I didn’t remember",
    hard: "I remembered with difficulty",
    good: "I remembered",
    easy: "I remembered easily",
  };
  const locale = "en";
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const number = new Intl.NumberFormat(locale);
  const wordCount = (count: number) => `${number.format(count)} ${count === 1 ? "word" : "words"}`;
  const phases = ["New", "Learning", "Review", "Relearning"];
  const dueLabels = {
    unscheduled: "Not scheduled",
    due: "Ready to practice",
    scheduled: "Scheduled",
  };
  const sorts = {
    default: "Study order",
    front: "Alphabetical",
    back: "Meaning",
    created: "Date added",
    last: "Last practiced",
    due: "Next review",
  };
  const messages = {
    changed: "Data changed. Reopen to use the latest version.",
    missing: "Missing profile. Wait for Sync or restore a backup.",
    invalid: "Invalid or unsupported data. Check the source.",
    duplicate: "Duplicate name or conflicting ID.",
    busy: "A save is in progress.",
  };
  const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  let lib: Library | null | undefined = $state();
  let section: Section = $state("home");
  let language = $state("en");
  let sidebarCollapsed = $state(false);
  let sidebarLabel = $derived(sidebarCollapsed ? "Show sidebar" : "Hide sidebar");
  let catalogQuery = $state("");
  let catalogRows = $derived(searchLanguages(catalogQuery));
  let languageSearchOpen = $state(false);
  let languageQuery = $state("");
  let topicsExpanded = $state(false);
  let wordsExpanded = $state(false);
  let browsePanel = $state<"filter" | "sort">();
  let workspaces = $state<Record<string, Workspace>>({ ":en": newWorkspace() });
  let workspace = $derived(workspaces[`:${language}`]);
  let screen: "list" | "study" | "done" = $state("list");
  let dialog:
    | "study-options"
    | "delete-language"
    | "delete-vocabulary"
    | "rename"
    | "move"
    | "deck"
    | "edit"
    | "limits"
    | "study-discard"
    | "ai-welcome"
    | "generate"
    | undefined = $state();
  let renameTarget = $state.raw<Deck>();
  let dialogTrigger = $state.raw<HTMLElement>();
  let deleting = $state.raw<{ target: Card | Deck; words: readonly Card[] }>();
  let searchTimer: number;
  let name = $state(""),
    front = $state(""),
    error = $state("");
  let editing: Card | undefined = $state();
  const detailsFor = (card?: Card): CardDetails => ({
    hint: card?.hint ?? "",
    example: card?.example ?? "",
    exampleTranslation: card?.exampleTranslation ?? "",
  });
  let cardDetails = $state(detailsFor());
  let editorMeanings = $state<Meaning[]>([]);
  let originalMeanings = "";
  let back = $derived(editorMeanings[0]?.translations[0] ?? "");
  let connectPanel = $state(false);
  let pendingRemoval = $state("");
  let aiConnected = $state(false);
  let translationLanguage = $state("");
  let aiRequest = $state.raw<AbortController>();
  let aiReview = $state.raw<Suggestion[]>();
  let aiError = $state("");
  let aiNotice = $state("");
  let bulkTarget = $state.raw<Deck>();
  let bulkDirty = $state(false);
  let bulkSummary = $state.raw<{ topic: string; message: string }>();
  let editingDeckId = $state("");
  let editingLimits: Deck | undefined = $state();
  let deletingLanguage = $state.raw<LanguageDeletion>();
  let confirmTopicDeletion = $state(false);
  let movingDeck: Deck | undefined = $state();
  let moveTo = $state("");
  let newPerDay = $state<number | null>(null);
  let reviewPerDay = $state<number | null>(null);
  let defaultProfile = $state.raw<Profile>();
  let defaultNewPerDay = $state<number | null>(null);
  let defaultReviewPerDay = $state<number | null>(null);
  const practiceKey = "lexicon:last-finite-practice";
  let unlimited = $state(true);
  let savingDefaults = $state(false);
  let queuedDefaults = false;
  let defaultsNotice = $state("");
  let reloadNotice = $state("");
  const validLimit = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  let invalidDefaults = $derived(
    !validLimit(defaultNewPerDay) || (!unlimited && !validLimit(defaultReviewPerDay)),
  );
  let session = $state.raw<{
    id: string;
    originScroll: number;
    started: number;
    scope: StudyScope;
    name: string;
    choices: SessionOptions;
    entries: readonly SessionEntry[];
  }>();
  let options = $state<{ scope: StudyScope; name: string }>();
  let lastChoices = $state.raw(defaultSessionOptions);
  let choices = $state({ ...defaultSessionOptions });
  let current: Item | undefined = $state();
  let typedAnswer = $state("");
  let hinted = $state(false);
  let pending: Review | undefined = $state();
  let intervals: number[] = $state([]);
  let busy = $state(false),
    reloading = $state(false),
    previewing = $state(false),
    blocked = $state(false),
    discard = $state(false);
  type SavedAnswer = {
    item: Item;
    event: Review;
    intervals: readonly number[];
    typed: string;
    hinted: boolean;
  };
  let answers = $state.raw<readonly SavedAnswer[]>([]);
  let practiced = $derived(new Set(answers.map(({ item }) => item.card.id)));
  let introduced = $derived(answers.filter(({ event }) => event.previousEventId === null).length);
  let endedEarly = $state(false),
    elapsed = $state(0),
    now = $state(0),
    generation = 0,
    dirty = false,
    closed = false;
  let main = $state<HTMLElement>();
  let flushSearch: (() => void) | undefined;
  const languageName = (code: string) =>
    code
      ? (lib?.languages.get(code)?.name ??
        catalogByCode.get(code)?.name ??
        languageNames.of(code) ??
        code)
      : "Unassigned";
  let languages = $derived.by(() => {
    const codes = new Set([
      ...builtInLanguageCodes.filter((code) => !lib?.profile.hiddenLanguages.has(code)),
      ...(lib?.languages.keys() ?? []),
      ...(lib?.languageConflicts ?? []),
      ...(lib?.deckLanguageCodes ?? []),
      ...(lib?.decks.map((d) => d.language ?? unassigned) ?? []),
    ]);
    if (lib?.activity.some((entry) => entry.language === unassigned)) codes.add(unassigned);
    const enabled = [...codes].filter(Boolean);
    enabled.sort(
      (a, b) => collator.compare(languageName(a), languageName(b)) || collator.compare(a, b),
    );
    return [...enabled, ...(codes.has(unassigned) ? [unassigned] : [])];
  });
  let languageDecks = $derived(
    lib?.decks.filter((d) => (d.language ?? unassigned) === language) ?? [],
  );
  let languageDeckIds = $derived(new Set(languageDecks.map((d) => d.id)));
  let languageWords = $derived.by(() => {
    let total = 0;
    let introduced = 0;
    for (const deck of languageDecks) {
      const study = lib?.study.get(deck.id);
      if (!study) continue;
      total += study.cardCount;
      introduced += study.items.filter((item) => item.lastId !== undefined).length;
    }
    return { total, introduced };
  });
  let canDeleteLanguage = $derived(!!language && !lib?.languageConflicts.has(language));
  let topic = $derived.by(() =>
    section === "language" ? languageDecks.find((d) => d.id === workspace.topic) : undefined,
  );
  let deckNames = $derived(new Map(lib?.decks.map((d) => [d.id, d.name])));
  let pool = $derived(topic ? (lib?.study.get(topic.id)?.items ?? []) : []);
  let aiVocabulary = $derived(
    aiReview || dialog === "generate"
      ? (lib?.cards ?? [])
          .filter((card) => !card.archived && languageDeckIds.has(card.deck))
          .flatMap((card) => card.meanings.map((meaning) => ({ ...meaning, word: card.front })))
      : [],
  );
  let languageIndex = $derived(
    languageSearchOpen && lib
      ? indexVocabulary(
          languageDecks.flatMap((deck) => lib?.study.get(deck.id)?.items ?? []),
          locale,
          false,
        )
      : [],
  );
  let languageMatches = $derived(
    languageQuery.trim()
      ? matchVocabulary(languageIndex, languageQuery, emptyFilters, locale, now)
      : [],
  );
  let vocabulary = $derived(indexVocabulary(pool, locale));
  let categories = $derived(
    [...new Set(pool.flatMap(({ card }) => (card.category ? [card.category] : [])))].sort(
      collator.compare,
    ),
  );
  let tags = $derived([...new Set(pool.flatMap(({ card }) => card.tags))].sort(collator.compare));
  let filtered = $derived(
    matchVocabulary(
      vocabulary,
      workspace.search,
      workspace.filters,
      locale,
      workspace.filters.due ? now : 0,
    ),
  );
  let matches = $derived(sortVocabulary(filtered, workspace.sort, collator));
  let pageCount = $derived(Math.max(1, Math.ceil(matches.length / vocabularyPageSize)));
  let page = $derived(Math.min(workspace.page, pageCount - 1));
  let rows = $derived(matches.slice(page * vocabularyPageSize, (page + 1) * vocabularyPageSize));
  let sortField = $derived(workspace.sort.split("-")[0]);
  let directions = $derived(
    sortField === "created"
      ? ["Oldest first", "Newest first"]
      : sortField === "last"
        ? ["Least recent first", "Most recent first"]
        : sortField === "due"
          ? ["Earliest first", "Latest first"]
          : ["A–Z", "Z–A"],
  );
  function applySort(value: string) {
    workspace.sort = value;
    resetResults();
    browsePanel = undefined;
    focus('[data-browse="sort"]');
  }
  let filterCount = $derived.by(() => {
    const { learning, due, category, tag } = workspace.filters;
    return learning.length + [due, category, tag].filter(Boolean).length;
  });
  let deckQueueEntries = $derived.by(() => {
    const data = lib;
    return data?.decks.map((deck) => ({ deck, summary: queue(data, now, deck.id) })) ?? [];
  });
  let deckQueues = $derived(
    new Map(deckQueueEntries.map(({ deck, summary }) => [deck.id, summary])),
  );
  let todayDate = $derived(lib ? localDay(lib.profile.day, now) : "");
  let homeActivity = $derived(
    lib && section === "home" ? studyActivityCounts(lib.activity, now) : new Map<string, number>(),
  );
  let streak = $derived(todayDate ? studyStreaks(homeActivity, todayDate).current : 0);
  let languageQueues = $derived.by(() => {
    const data = lib;
    return new Map(
      data ? languages.map((code) => [code, scopedQueue(data, now, { language: code })]) : [],
    );
  });
  let ready = $derived(topic ? deckQueues.get(topic.id) : undefined);
  let sessionQueue = $derived(lib && session ? scopedQueue(lib, now, session.scope) : undefined);
  let sessionTotal = $derived(session?.entries.length ?? 1);
  let optionQueue = $derived(lib && options ? scopedQueue(lib, now, options.scope) : undefined);
  let configuredWords = $derived(optionQueue ? initialWords(optionQueue, choices) : []);
  const vocabularyChoices = [
    { value: "scheduled", label: "Due for review" },
    { value: "new", label: "New words" },
    { value: "all", label: "Review and new words" },
  ] as const;
  let sessionContext = $derived(session && studyContext(session.scope, session.name));
  let currentDirection = $derived(
    session?.entries.find(({ item }) => item.card.id === current?.card.id)?.direction ?? "forward",
  );
  let reversed = $derived(currentDirection === "reverse");
  let typing = $derived(session?.choices.mode === "type");
  let accepted = $derived.by(() => {
    if (!current) return [];
    const card = current.card;
    const currentLanguage = lib?.study.get(card.deck)?.deck.language;
    const peers = reversed
      ? (lib?.items ?? [])
          .filter((item) => lib?.study.get(item.card.deck)?.deck.language === currentLanguage)
          .map((item) => item.card)
      : [];
    return acceptedAnswers(card, currentDirection, peers);
  });
  let hint = $derived(answerHint(accepted[0] ?? "", reversed ? undefined : current?.card.hint));
  let exactMatch = $derived(matchesAnswer(typedAnswer, accepted));
  let sessionLabel = $derived(
    session &&
      [
        session.choices.mode === "type" ? "Type answer" : "Flashcards",
        reversed ? "Meaning → Word" : "Word → Meaning",
      ].join(" · "),
  );
  function studyContext(scope: StudyScope, fallback: string) {
    if ("language" in scope) return `${languageName(scope.language)} · All topics`;
    const source = lib?.study.get(scope.deckId)?.deck;
    if (!source) return fallback;
    return `${languageName(source.language ?? unassigned)} · ${source.name}`;
  }
  let overview = $derived.by(() =>
    !topic && section === "language" ? languageQueues.get(language) : undefined,
  );
  function problem(e: unknown) {
    return e instanceof Problem ? messages[e.code] + " " + e.path : "Could not access vault files.";
  }
  function duration(ms: number) {
    const unit = ms < 3600000 ? 60000 : ms < 86400000 ? 3600000 : 86400000;
    return (
      Math.max(1, Math.round(ms / unit)) +
      " " +
      (unit === 60000 ? "min" : unit === 3600000 ? "hr" : "d")
    );
  }
  function focus(selector = "h2", preventScroll = false) {
    void tick().then(() => {
      main?.querySelector<HTMLElement>(selector)?.focus({ preventScroll });
    });
  }
  function list() {
    const scroll = session?.originScroll ?? (topic ? workspace.scroll : 0);
    finishSearch();
    if (section === "language" && lib && !languages.includes(language)) {
      section = "home";
    }
    if (topic) validateFilters();
    screen = "list";
    options = undefined;
    session = undefined;
    answers = [];
    current = undefined;
    pending = undefined;
    intervals = [];
    error = "";
    discard = false;
    if (scroll) {
      void tick().then(() => {
        const library = main?.querySelector(".library");
        if (library) library.scrollTop = scroll;
        library?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
      });
    } else focus("h1");
  }
  function rememberVocabularyScroll() {
    if (topic) workspace.scroll = main?.querySelector(".library")?.scrollTop ?? 0;
  }
  function navigate(destination: Exclude<Section, "language">) {
    rememberVocabularyScroll();
    browsePanel = undefined;
    workspace.inspected = undefined;
    languageSearchOpen = false;
    languageQuery = "";
    section = destination;
    if (destination === "catalog") catalogQuery = "";
    if (destination === "settings") readStudyDefaults();
    list();
  }
  function readStudyDefaults() {
    if (savingDefaults) return;
    defaultsNotice = reloadNotice = "";
    defaultProfile = lib?.profile;
    defaultNewPerDay = defaultProfile?.newPerDay ?? null;
    unlimited = defaultProfile?.reviewPerDay === undefined;
    const last: unknown = app.loadLocalStorage(practiceKey);
    defaultReviewPerDay = defaultProfile?.reviewPerDay ?? (validLimit(last) ? last : 100);
  }
  async function saveDefaults() {
    if (savingDefaults) {
      queuedDefaults = true;
      return;
    }
    if (busy || reloading) return;
    savingDefaults = true;
    try {
      do {
        queuedDefaults = false;
        const old = defaultProfile;
        if (!old || invalidDefaults || defaultNewPerDay == null) return;
        const limits = {
          newPerDay: defaultNewPerDay,
          reviewPerDay: unlimited ? undefined : (defaultReviewPerDay ?? undefined),
        };
        if (old.newPerDay === limits.newPerDay && old.reviewPerDay === limits.reviewPerDay) return;
        const finite = defaultReviewPerDay;
        defaultsNotice = "";
        await save(
          async () => {
            if (validLimit(finite)) app.saveLocalStorage(practiceKey, finite);
            await service.setStudyDefaults(old, limits);
          },
          () => {
            defaultProfile = lib?.profile;
            defaultsNotice = "Saved";
          },
        );
        if (error || blocked || closed) return;
      } while (queuedDefaults);
    } finally {
      savingDefaults = false;
    }
  }
  function openLanguage(code: string, deckId?: string) {
    rememberVocabularyScroll();
    browsePanel = undefined;
    if (language !== code) workspace.inspected = undefined;
    const key = `:${code}`;
    if (!workspaces[key]) workspaces[key] = newWorkspace();
    language = code;
    section = "language";
    languageSearchOpen = false;
    languageQuery = "";
    topicsExpanded = false;
    wordsExpanded = false;
    if (deckId) {
      workspace.topic = deckId;
      workspace.query = workspace.search = "";
      workspace.filters = { ...emptyFilters };
      resetResults();
    } else workspace.topic = undefined;
    list();
  }
  function openDeck(deck: Deck) {
    openLanguage(deck.language ?? unassigned, deck.id);
  }
  function toggleLanguageSearch() {
    languageSearchOpen = !languageSearchOpen;
    if (!languageSearchOpen) languageQuery = "";
    focus(languageSearchOpen ? ".language-search-input" : ".language-search-button");
  }
  function findWord(item: Item) {
    const destination = lib?.study.get(item.card.deck)?.deck;
    if (!destination) return;
    openDeck(destination);
    wordsExpanded = true;
    workspace.inspected = item.card.id;
    const index = matches.findIndex(({ item: row }) => row.card.id === item.card.id);
    workspace.page = Math.max(0, Math.floor(index / vocabularyPageSize));
    focus(`[data-card-id="${item.card.id}"]`);
  }
  function toggleWord(id: string) {
    workspace.inspected = workspace.inspected === id ? undefined : id;
  }
  function resetResults() {
    workspace.inspected = undefined;
    workspace.page = 0;
    workspace.scroll = 0;
  }
  function clearFilters() {
    workspace.filters = { ...emptyFilters };
    resetResults();
    if (!browsePanel) focus('[data-browse="filter"]');
  }
  function validateFilters() {
    if (!categories.includes(workspace.filters.category)) workspace.filters.category = "";
    if (!tags.includes(workspace.filters.tag)) workspace.filters.tag = "";
  }
  function searchCards(value: string) {
    const view = workspace;
    view.query = value;
    resetResults();
    window.clearTimeout(searchTimer);
    flushSearch = () => {
      view.search = view.query;
      view.page = 0;
    };
    searchTimer = window.setTimeout(finishSearch, 140);
  }
  function finishSearch() {
    window.clearTimeout(searchTimer);
    flushSearch?.();
    flushSearch = undefined;
  }
  function changePage(next: number) {
    if (next < 0 || next >= pageCount) return;
    workspace.inspected = undefined;
    workspace.page = next;
    workspace.scroll = 0;
    focus(`[data-card-id="${matches[next * vocabularyPageSize].item.card.id}"]`);
  }
  function toggleBrowse(panel: "filter" | "sort") {
    browsePanel = browsePanel === panel ? undefined : panel;
  }
  function showDialog(next: NonNullable<typeof dialog>, trigger?: HTMLElement) {
    if (!dialog) dialogTrigger = trigger?.closest("details")?.querySelector("summary") ?? trigger;
    const menu = trigger?.closest("details");
    if (menu) menu.open = false;
    error = "";
    dialog = next;
  }
  function newDeck(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    name = "";
    showDialog("deck", event.currentTarget);
  }
  function confirmDeleteLanguage(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    if (!lib) return;
    deletingLanguage = languageDeletion(lib, language);
    if (!deletingLanguage) return;
    confirmTopicDeletion = false;
    showDialog("delete-language", event.currentTarget);
  }
  function rename(target: Deck, trigger: HTMLElement) {
    renameTarget = target;
    name = target.name;
    showDialog("rename", trigger);
  }
  function deleteVocabulary(target: Card | Deck, trigger: HTMLElement) {
    deleting = {
      target,
      words:
        target.type === "card" ? [target] : (lib?.cards.filter((c) => c.deck === target.id) ?? []),
    };
    showDialog("delete-vocabulary", trigger);
  }
  function cancelVocabularyDeletion() {
    if (deleting?.target.type === "card") {
      dialog = "edit";
      error = "";
    } else closeDialog();
  }
  function closeDialog() {
    if (dialog === "study-options") options = undefined;
    cancelAi();
    aiReview = undefined;
    dialog = undefined;
    discard = false;
    error = "";
  }
  function requestDialogClose() {
    if (busy) return;
    if (dialog === "study-discard") closeDialog();
    else if (dialog === "delete-vocabulary") cancelVocabularyDeletion();
    else if (
      (dialog === "edit" &&
        (front !== (editing?.front ?? "") ||
          JSON.stringify(cardDetails) !== JSON.stringify(detailsFor(editing)) ||
          JSON.stringify(editorMeanings) !== originalMeanings ||
          !!aiReview)) ||
      (dialog === "deck" && name.trim()) ||
      (dialog === "rename" && name !== renameTarget?.name) ||
      (dialog === "move" && moveTo) ||
      (dialog === "generate" && bulkDirty) ||
      (dialog === "limits" &&
        (newPerDay !== (editingLimits?.limits.newPerDay ?? null) ||
          reviewPerDay !== (editingLimits?.limits.reviewPerDay ?? null)))
    )
      discard = true;
    else closeDialog();
  }
  function moveDeck(deck: Deck, trigger: HTMLElement) {
    movingDeck = deck;
    moveTo = "";
    showDialog("move", trigger);
  }
  function leave() {
    if (pending) showDialog("study-discard", main?.querySelector(".retry") ?? undefined);
    else if (screen === "study") finishReview(true);
    else list();
  }
  function editor(card: Card | undefined, trigger: HTMLElement) {
    if (!topic) return;
    rememberVocabularyScroll();
    browsePanel = undefined;
    editing = card;
    editingDeckId = topic.id;
    front = card?.front ?? "";
    cardDetails = detailsFor(card);
    editorMeanings = card
      ? $state.snapshot(card.meanings)
      : [{ id: service.id(), translations: [""], examples: [] }];
    originalMeanings = JSON.stringify(editorMeanings);
    connectPanel = false;
    pendingRemoval = "";
    translationLanguage = defaultTranslation(topic);
    aiError = aiNotice = "";
    showDialog("edit", trigger);
  }
  function defaultTranslation(deck: Deck) {
    return deck.answerLanguage ?? languageTag(navigator.language) ?? "en";
  }
  function openBulk(trigger: HTMLElement) {
    if (!topic) return;
    bulkTarget = topic;
    bulkDirty = false;
    bulkSummary = undefined;
    showDialog("generate", trigger);
  }
  function addMeaning() {
    editorMeanings.push({ id: service.id(), translations: [""], examples: [] });
  }
  function validMeanings() {
    return editorMeanings.every(({ translations }) => {
      const accepted = translations.filter((value) => value.trim()).map(normalizeVocabulary);
      return !!translations[0].trim() && new Set(accepted).size === accepted.length;
    });
  }
  function cleanedMeanings() {
    return editorMeanings.map((meaning) => ({
      ...$state.snapshot(meaning),
      translations: meaning.translations.map((value) => value.trim()).filter(Boolean),
      examples: meaning.examples.map((value) => value.trim()).filter(Boolean),
      context: meaning.context?.trim() || undefined,
    }));
  }
  function cancelAi() {
    aiRequest?.abort();
    aiRequest = undefined;
  }
  async function generateAutocomplete(direction: "word" | "translation") {
    if (!aiConnected || !language) {
      connectPanel = true;
      return;
    }
    const translated = translationLanguage.trim();
    if (!topic || !language || !translated || !chatGPT.provider || aiRequest) return;
    const controller = new AbortController();
    aiRequest = controller;
    aiError = aiNotice = "";
    try {
      const suggestions = await autocomplete(
        chatGPT.provider,
        {
          direction,
          term: direction === "word" ? front : back,
          meaning: direction === "word" ? back.trim() || undefined : undefined,
          language: topic.studyLanguage ?? language,
          translationLanguage: translated,
          topic: topic.name,
          level: topic.level,
        },
        controller.signal,
      );
      if (!controller.signal.aborted) {
        aiReview = suggestions;
        await tick();
        main?.ownerDocument.querySelector<HTMLElement>(".lexicon-dialog .ai-review-title")?.focus();
      }
    } catch (failure) {
      if (!controller.signal.aborted) aiError = aiMessage(failure);
    } finally {
      if (aiRequest === controller) aiRequest = undefined;
    }
  }
  function persistGenerated(
    deck: string,
    code: string,
    selected: Suggestion[],
    done: (summary: string) => void,
    partial: (summary: string) => void,
  ) {
    let result: Awaited<ReturnType<Service["saveGenerated"]>>;
    void save(
      async () => {
        result = await service.saveGenerated(deck, code, selected);
      },
      () => {
        const summary = `${result.added} added, ${result.updated} updated, ${result.duplicates} duplicates skipped.`;
        if (result.incomplete) {
          partial(`Could not finish saving. ${summary} Retry the remaining selection.`);
        } else done(summary);
      },
    );
  }
  function saveSuggestions(selected: Suggestion[]) {
    const draft = $state.snapshot(editorMeanings);
    for (const { word, translations, examples, context, level } of selected) {
      const content = { translations, examples, context, level };
      if (front.trim() && normalizeVocabulary(front) !== normalizeVocabulary(word)) {
        aiError = "The word changed. Dismiss this preview and try again.";
        return;
      }
      const target =
        draft.find((m) => sameMeaning(m, content)) ??
        draft.find((m) => !m.translations.some((t) => t.trim()));
      if (!target) draft.push({ ...content, id: service.id() });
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
        draft.length > meaningLimit ||
        draft.some((m) => m.translations.length > 8 || m.examples.length > 6)
      ) {
        aiError = "Too many meanings, synonyms or examples. Select fewer suggestions.";
        return;
      }
    }
    const first = selected[0];
    if (!front.trim()) front = first.word;
    if (sameMeaning(draft[0], first)) {
      if (!cardDetails.hint.trim()) cardDetails.hint = first.hint ?? "";
      if (!cardDetails.exampleTranslation.trim() && draft[0].examples[0] === first.examples[0])
        cardDetails.exampleTranslation = first.exampleTranslation ?? "";
    }
    editorMeanings = draft;
    aiReview = undefined;
    aiError = "";
    aiNotice = "Suggestions applied to draft. Review before saving.";
  }
  function saveTopicSuggestions(selected: Suggestion[], partial: (summary: string) => void) {
    if (!bulkTarget) return;
    const deck = bulkTarget.id;
    persistGenerated(
      deck,
      bulkTarget.language ?? unassigned,
      selected,
      (summary) => {
        bulkSummary = { topic: deck, message: summary };
        closeDialog();
      },
      partial,
    );
  }
  function dialogTitle() {
    if (discard) return "Discard changes?";
    switch (dialog) {
      case "study-options":
        return "Study session";
      case "ai-welcome":
        return "You’re using your ChatGPT plan";
      case "study-discard":
        return "Leave without confirming this answer?";
      case "generate":
        return "Generate topic vocabulary";
      case "delete-language":
        return deletingLanguage
          ? `Delete ${languageName(deletingLanguage.code)}?`
          : "Delete language?";
      case "delete-vocabulary":
        return deleting?.target.type === "deck"
          ? `Delete ${deleting.target.name}?`
          : "Delete word?";
      case "rename":
        return "Rename topic";
      case "limits":
        return "Study limits";
      case "move":
        return "Move topic";
      case "deck":
        return "New topic";
      default:
        return editing ? "Edit word" : "Add word";
    }
  }
  function editLimits(deck: Deck, trigger: HTMLElement) {
    editingLimits = deck;
    newPerDay = deck.limits.newPerDay ?? null;
    reviewPerDay = deck.limits.reviewPerDay ?? null;
    showDialog("limits", trigger);
  }
  function advance() {
    const eligible = new Map(sessionQueue?.all.map((item) => [item.card.id, item]));
    current = undefined;
    for (const { item } of session?.entries ?? []) {
      if (practiced.has(item.card.id)) continue;
      const live = eligible.get(item.card.id);
      if (same(item, live)) {
        current = live;
        break;
      }
    }
    current ??= session?.entries
      .filter(({ item }) => practiced.has(item.card.id))
      .map(({ item }) => eligible.get(item.card.id))
      .find((item) => item?.reviews.at(-1)?.sessionId === session?.id);
    intervals = [];
    typedAnswer = "";
    hinted = false;
    if (current) {
      screen = "study";
      void tick().then(() => {
        const pane = main?.querySelector(".review-scroll");
        if (pane) pane.scrollTop = 0;
        focus(typing ? ".typed-answer" : ".study-prompt", true);
      });
    } else finishReview(practiced.size < sessionTotal);
  }
  function finishReview(early: boolean, notice = "") {
    if (!answers.length) {
      list();
      error = notice;
      return;
    }
    elapsed = Math.max(0, service.now() - (session?.started ?? service.now()));
    endedEarly = early;
    current = undefined;
    pending = undefined;
    intervals = [];
    discard = false;
    error = notice;
    screen = "done";
    focus("h1");
  }
  function configureStudy(scope: StudyScope, name: string, trigger: HTMLElement) {
    if (!lib) return;
    rememberVocabularyScroll();
    options = { scope, name };
    now = service.now();
    choices = { ...lastChoices };
    showDialog("study-options", trigger);
  }
  async function startConfiguredStudy(event: SubmitEvent) {
    event.preventDefault();
    if (!options || busy) return;
    const { scope, name } = options;
    busy = true;
    error = "";
    try {
      await refresh();
      if (closed || blocked || !configuredWords.length) return;
      const selected = $state.snapshot(choices);
      const entries = snapshotEntries(configuredWords, selected.direction);
      closeDialog();
      lastChoices = selected;
      session = {
        id: service.id(),
        scope,
        name,
        choices: selected,
        entries,
        originScroll: main?.querySelector(".library")?.scrollTop ?? 0,
        started: service.now(),
      };
      answers = [];
      advance();
      try {
        await studyPreferences.write(selected);
      } catch {
        error = "Could not remember the study choices.";
      }
    } finally {
      busy = false;
      if (dirty && !closed && !blocked) void refresh();
    }
  }
  async function refresh(saved = false) {
    if (closed) return;
    dirty = false;
    const token = ++generation;
    try {
      const data = await service.scan();
      if (token !== generation) return;
      now = service.now();
      const item = current;
      if (
        screen === "study" &&
        session &&
        item &&
        !pending &&
        (!data ||
          data.profile.fingerprint !== lib?.profile.fingerprint ||
          !scopedQueue(data, now, session.scope).all.some((i) => same(item, i)))
      ) {
        if (answers.length) finishReview(true, messages.changed);
        else {
          list();
          error = messages.changed;
        }
      }
      lib = data;
      if (section === "language" && !languages.includes(language) && screen === "list") {
        navigate("home");
      }
      if (topic && screen === "list") validateFilters();
      if (blocked) error = "";
      blocked = false;
    } catch (e) {
      if (token !== generation) return;
      blocked = true;
      error = (saved ? "Saved locally. Reload required. " : "") + problem(e);
    }
  }
  async function reload() {
    if (reloading || busy) return;
    const recovering = blocked;
    reloading = true;
    await refresh();
    if (section === "settings" && !blocked) {
      readStudyDefaults();
      reloadNotice = "Library reloaded.";
    }
    reloading = false;
    if (recovering || blocked) focus(blocked ? ".reload" : "h1");
  }
  async function save(action: () => Promise<void>, after: () => void) {
    if (busy) return;
    busy = true;
    generation++;
    error = "";
    try {
      await action();
      await refresh(true);
      if (!blocked) after();
      else if (screen === "study" && answers.length && !pending) {
        finishReview(true, error);
        focus(".reload");
      } else {
        dialog = undefined;
        screen = "list";
        session = undefined;
        current = undefined;
        focus(".reload");
      }
    } catch (e) {
      error = problem(e);
      if (pending) focus(".retry");
      else focus(".pf-notice");
    } finally {
      busy = false;
      if (dirty && !pending && !blocked) void refresh();
    }
  }
  async function reveal(keyboard: boolean) {
    if (!current || busy || previewing || intervals.length) return;
    const item = current;
    previewing = true;
    error = "";
    try {
      const values = await service.preview(item);
      if (item === current) {
        intervals = values;
        await tick();
        const answer = main?.querySelector<HTMLElement>(".study-answer");
        const rating = main?.querySelector<HTMLButtonElement>(".grades button");
        const viewport = main?.querySelector(".review-scroll")?.getBoundingClientRect();
        const rect = rating?.getBoundingClientRect();
        const visible =
          rect && viewport && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
        (keyboard && visible ? rating : answer)?.focus({ preventScroll: true });
      }
    } catch {
      if (item === current) error = messages.invalid;
    } finally {
      previewing = false;
    }
  }
  function rate(grade: Grade) {
    if (busy || !lib || !current || !session || !intervals.length || blocked) return;
    const item = current;
    const scope = session.scope;
    const event =
      pending ??
      service.prepare(lib, item, grade, session.id, {
        mode: session.choices.mode,
        direction: currentDirection,
      });
    pending = event;
    void save(async () => {
      await service.commit(item, event, scope);
      answers = [
        ...answers,
        { item, event, intervals: [...intervals], typed: typedAnswer, hinted },
      ];
      pending = undefined;
      current = undefined;
    }, advance);
  }
  function undoAnswer() {
    const last = answers.at(-1);
    if (!last || !session || busy || pending || previewing || blocked) return;
    const scope = session.scope;
    void save(
      async () => {
        await service.undo(last.item, last.event, scope);
        answers = answers.slice(0, -1);
        current = undefined;
      },
      () => {
        current = lib?.study.get(last.item.card.deck)?.items.find((item) => same(last.item, item));
        if (!current) {
          finishReview(true, messages.changed);
          return;
        }
        intervals = [...last.intervals];
        typedAnswer = last.typed;
        hinted = last.hinted;
        screen = "study";
        focus(".study-answer");
      },
    );
  }
  function keyboard(e: KeyboardEvent) {
    if (dialog) return;
    if (e.key === "Escape" && screen === "list" && languageSearchOpen) {
      e.preventDefault();
      e.stopPropagation();
      toggleLanguageSearch();
      return;
    }
    if (e.key === "Escape" && screen === "study" && !busy && !discard && !e.isComposing) {
      leave();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && e.target instanceof Element) {
      const disclosure = e.target.closest<HTMLDetailsElement>(".context-actions[open]");
      if (disclosure) {
        disclosure.open = false;
        disclosure.querySelector("summary")?.focus();
        e.preventDefault();
        return;
      }
    }
    if (e.key === "Escape" && browsePanel && screen === "list") {
      const panel = browsePanel;
      browsePanel = undefined;
      focus(`[data-browse="${panel}"]`);
      e.preventDefault();
      return;
    }
    if (
      screen !== "study" ||
      busy ||
      blocked ||
      discard ||
      e.repeat ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.defaultPrevented ||
      e.isComposing ||
      (e.target instanceof Element &&
        e.target.closest("input, textarea, select, [contenteditable]")) ||
      pending
    )
      return;
    if (
      e.key === " " &&
      !typing &&
      !intervals.length &&
      (!(e.target instanceof Element) || !e.target.closest("button:not(.reveal)"))
    ) {
      e.preventDefault();
      e.stopPropagation();
      void reveal(true);
    }
    if (intervals.length && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      rate(ratings[Number(e.key) - 1]);
    }
  }
  function iconTooltip(button: HTMLButtonElement) {
    const label = button.getAttribute("aria-label");
    if (label) setTooltip(button, label);
  }
  onMount(() => {
    let timer: number;
    const changed = () => {
      dirty = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (dirty && !busy && !pending && !blocked) void refresh();
      }, 180);
    };
    target.addEventListener("pf-refresh", changed);
    target.addEventListener("keydown", keyboard);
    const dismissOutside = (event: Event) => {
      if (!(event.target instanceof Element)) return;
      if (
        browsePanel &&
        !main?.querySelector(".dictionary-tools .context-panel")?.contains(event.target) &&
        !event.target.closest("[data-browse]")
      )
        browsePanel = undefined;
      for (const menu of main?.querySelectorAll<HTMLDetailsElement>(".context-actions[open]") ?? [])
        if (!menu.contains(event.target)) menu.open = false;
    };
    target.ownerDocument.addEventListener("pointerdown", dismissOutside);
    target.ownerDocument.addEventListener("focusin", dismissOutside);
    const clock = window.setInterval(() => {
      if (!busy) {
        now = service.now();
        const day = lib && localDay(lib.profile.day, now);
        if (
          day &&
          (day !== lastDay || lib?.profile.day.resolvedOptions().timeZone !== systemZone())
        ) {
          lastDay = day;
          changed();
        }
      }
    }, 10000);
    let lastDay = "";
    void chatGPT.provider?.connection.status().then(
      (status) => {
        if (!closed)
          aiConnected = status.profiles.some((item) => item.id === status.active && item.connected);
      },
      () => undefined,
    );
    void studyPreferences
      .read()
      .then(
        (saved) => (lastChoices = saved),
        () => {},
      )
      .then(() => refresh());
    return () => {
      closed = true;
      cancelAi();
      generation++;
      clearInterval(clock);
      clearTimeout(timer);
      clearTimeout(searchTimer);
      target.removeEventListener("pf-refresh", changed);
      target.removeEventListener("keydown", keyboard);
      target.ownerDocument.removeEventListener("pointerdown", dismissOutside);
      target.ownerDocument.removeEventListener("focusin", dismissOutside);
    };
  });
</script>

{#snippet icon(
  name:
    | Section
    | "deck"
    | "add"
    | "search"
    | "close"
    | "back"
    | "edit"
    | "play"
    | "sidebar"
    | "more"
    | "check"
    | "chevron"
    | "undo"
    | "sparkles"
    | "sort"
    | "flame",
)}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {#if name === "sort"}<path d="M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4" />
    {:else if name === "sparkles"}
      <path d="M12 3 14.4 9.6 21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" />
      <path d="M19 3v4m-2-2h4" />
    {:else if name === "language" || name === "home"}
      <path d="M12 7c-3-3-6-3-9-2v14c3-1 6-1 9 2 3-3 6-3 9-2V5c-3-1-6-1-9 2v14" />
    {:else if name === "sidebar"}
      <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" />
    {:else if name === "check"}
      <path d="m5 12 4 4 10-10" />
    {:else if name === "undo"}
      <path d="M9 4 4 9l5 5M4 9h10a5 5 0 0 1 0 10h-2" />
    {:else if name === "chevron"}
      <path d="m9 6 6 6-6 6" />
    {:else if name === "flame"}
      <path
        d="M12 22c-4 0-7-3-7-7 0-4 3-7 5-10 .2 3 2 4 2 4 2-2 3-5 3-7 5 6 6 10 4 15-1 3-4 5-7 5z"
      />
    {:else if name === "settings"}
      <path d="M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M11 4v4m5 2v4M8 16v4" />
    {:else if name === "deck"}
      <rect x="7" y="3" width="13" height="16" rx="2" /><path d="M4 7v12a2 2 0 0 0 2 2h10" />
    {:else if name === "add" || name === "catalog"}
      <path d="M12 5v14M5 12h14" />
    {:else if name === "search"}
      <circle cx="10.5" cy="10.5" r="5.5" /><path d="m15 15 4 4" />
    {:else if name === "close"}
      <path d="m6 6 12 12M18 6 6 18" />
    {:else if name === "back"}
      <path d="m12 6-6 6 6 6M6 12h13" />
    {:else if name === "edit"}
      <path d="m14 6 4 4M4 20l5-1L20 8l-4-4L5 15z" />
    {:else if name === "more"}
      <circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle
        cx="19"
        cy="12"
        r="1"
      />
    {:else}
      <path d="m9 5 10 7-10 7z" />
    {/if}
  </svg>
{/snippet}

{#snippet meaningsDisplay(card: Card)}
  {#each card.meanings as meaning (meaning.id)}
    <div class="meaning-summary">
      <strong>{meaning.translations.map(markdownPreview).join(", ")}</strong>
      {#if meaning.context || meaning.level}
        <p class="caption">{[meaning.context, meaning.level].filter(Boolean).join(" · ")}</p>
      {/if}
      {#each meaning.examples as example, index (index)}
        <CardMarkdown source={example} />
      {/each}
    </div>
  {/each}
{/snippet}

{#snippet addDeck(iconOnly = false)}
  <button
    class={iconOnly ? "quiet icon" : "primary"}
    aria-label="Add topic"
    {@attach iconTooltip}
    onclick={newDeck}
  >
    {@render icon("add")}
    {#if !iconOnly}Add topic{/if}
  </button>
{/snippet}

{#snippet flag(code: string)}
  <span class="flag" aria-hidden="true">
    {#if catalogByCode.has(code)}{catalogByCode.get(code)?.flag}{:else}{@render icon(
        "language",
      )}{/if}
  </span>
{/snippet}

{#snippet moreIcon()}{@render icon("more")}{/snippet}

{#snippet reviewButton(scope: StudyScope, name: string, label = "Study", disabled = false)}
  <div class="study-launch actions">
    <button
      class="primary"
      aria-label={`${label}: ${name}`}
      {disabled}
      onclick={(e) => configureStudy(scope, name, e.currentTarget)}
    >
      {label}
    </button>
  </div>
{/snippet}

{#snippet topicOptions(d: Deck)}
  <ContextMenu label={`Topic options: ${d.name}`} trigger={moreIcon}>
    <button class="quiet" onclick={(e) => rename(d, e.currentTarget)}>Rename topic</button>
    <button class="quiet" onclick={(e) => editLimits(d, e.currentTarget)}>Study limits</button>
    <button class="quiet" onclick={(e) => moveDeck(d, e.currentTarget)}>Move topic</button>
    <button class="quiet" onclick={(e) => deleteVocabulary(d, e.currentTarget)}>
      Delete topic
    </button>
  </ContextMenu>
{/snippet}

{#snippet workload(summary: ReturnType<typeof queue>)}
  {#if summary.due.length}
    <span class="due-count">{`${number.format(summary.due.length)} to practice`}</span>
  {/if}
  {#if summary.due.length && summary.fresh.length}
    ·
  {/if}
  {#if summary.fresh.length}
    {`${number.format(summary.fresh.length)} new`}
  {/if}
{/snippet}

{#snippet studyCard(
  summary: ReturnType<typeof queue>,
  scope: StudyScope,
  name: string,
  label: string,
)}
  <div class="practice-hero">
    <div>
      <h2>{number.format(summary.all.length)} available</h2>
      <p class="caption">
        {#if summary.all.length}{@render workload(summary)}{:else}Nothing scheduled today{/if}
      </p>
    </div>
    {@render reviewButton(scope, name, label, !summary.all.length)}
  </div>
{/snippet}

{#snippet undoButton()}
  {#if answers.length && !pending}
    <button class="quiet undo-answer" disabled={busy || previewing} onclick={undoAnswer}>
      {@render icon("undo")} Undo last answer
    </button>
  {/if}
{/snippet}

<main class="pf" bind:this={main} inert={!!dialog} aria-hidden={dialog ? true : undefined}>
  {#if lib && !blocked && screen === "list"}
    <div class={["pf-workspace", { "sidebar-collapsed": sidebarCollapsed }]}>
      <button
        class="quiet icon sidebar-toggle"
        aria-label={sidebarLabel}
        aria-expanded={!sidebarCollapsed}
        aria-controls={sidebarId}
        title={sidebarLabel}
        onclick={() => (sidebarCollapsed = !sidebarCollapsed)}
      >
        {@render icon("sidebar")}
      </button>
      <div class="sidebar-clip">
        <nav
          class="sidebar"
          id={sidebarId}
          aria-labelledby={`${sidebarId}-label`}
          inert={sidebarCollapsed}
        >
          <span id={`${sidebarId}-label`} hidden>Navigation</span>
          <div class="sidebar-top">
            <button
              class="nav-item brand"
              aria-label="Lexicon — Home"
              aria-current={section === "home" ? "page" : undefined}
              onclick={() => navigate("home")}
            >
              <span class="brand-mark">{@render icon("home")}</span>Lexicon
            </button>
          </div>
          <div class="language-nav">
            <div class="language-nav-header">
              <span class="caption section-heading">Languages</span>
              <button
                class="quiet icon"
                aria-label="Add language"
                {@attach iconTooltip}
                aria-current={section === "catalog" ? "page" : undefined}
                onclick={() => {
                  navigate("catalog");
                  focus(".catalog-search");
                }}
              >
                {@render icon("add")}
              </button>
            </div>
            <div class="language-nav-list">
              {#each languages as code (code)}
                {const count = $derived(languageQueues.get(code)?.all.length ?? 0)}
                <button
                  class="nav-item"
                  aria-current={section === "language" && language === code ? "page" : undefined}
                  onclick={() => openLanguage(code)}
                >
                  {@render flag(code)}
                  <span>{languageName(code)}</span>
                  {#if count}<small
                      class="nav-count"
                      aria-label={`${number.format(count)} available`}
                    >
                      {number.format(count)}
                    </small>{/if}
                </button>
              {/each}
            </div>
          </div>
          <div class="settings-nav">
            <button
              class="nav-item"
              aria-current={section === "settings" ? "page" : undefined}
              onclick={() => navigate("settings")}
            >
              {@render icon("settings")} Settings
            </button>
          </div>
        </nav>
      </div>

      <section class="library" aria-labelledby={libraryTitle}>
        <header class="library-header">
          {#if section === "catalog"}
            <button class="quiet" onclick={() => navigate("home")}>
              {@render icon("back")} Home
            </button>
          {/if}
          {#if topic}
            <button class="quiet topic-back" onclick={() => openLanguage(language)}>
              {@render icon("back")}
              {languageName(language)}
            </button>
          {/if}
          <div class="toolbar">
            <h1 class="page-title" id={libraryTitle} tabindex="-1">
              {#if overview}
                <span class="language-mark">{@render flag(language)}</span>
              {:else if topic}
                <span class="topic-icon">{@render icon("deck")}</span>
              {/if}
              {topic
                ? topic.name
                : section === "language"
                  ? languageName(language)
                  : sections[section]}
            </h1>
            {#if topic}
              {@render topicOptions(topic)}
            {:else if overview}
              <div class="actions">
                {#if canDeleteLanguage}
                  <ContextMenu label="Language options" trigger={moreIcon}>
                    <button class="quiet" onclick={confirmDeleteLanguage}> Delete language </button>
                  </ContextMenu>
                {/if}
                <button
                  class="icon language-search-button"
                  aria-label="Search words"
                  aria-expanded={languageSearchOpen}
                  {@attach iconTooltip}
                  onclick={toggleLanguageSearch}
                >
                  {@render icon("search")}
                </button>
              </div>
            {:else if section === "home"}
              <span class="home-streak caption">
                {@render icon("flame")}
                {number.format(streak)}-day streak
              </span>
            {/if}
          </div>
        </header>
        {#if error && !dialog}<p class="problem pf-notice" role="alert">{error}</p>{/if}
        {#if lib.warnings}
          <p class="pf-notice warning">
            Check for duplicate, missing or out-of-order records: {lib.warnings}
          </p>
        {/if}
        {#if section === "home"}
          <div class="home page-grid">
            <section class="panel-section study-queue">
              <h2>My languages</h2>
              <ul class="plain-list" role="list">
                {#each languageQueues as [code, summary] (code)}
                  <li class="daily-entry">
                    <button
                      class="quiet daily-language-link"
                      aria-label={languageName(code)}
                      onclick={() => openLanguage(code)}
                    >
                      <span class="language-mark">{@render flag(code)}</span>
                      <span>
                        <strong>{languageName(code)}</strong>
                        <small>
                          {#if summary.all.length}
                            {@render workload(summary)}
                          {:else if lib.decks.some((deck) => (deck.language ?? unassigned) === code && lib?.study.get(deck.id)?.cardCount)}
                            Nothing scheduled today
                          {:else}
                            No words yet
                          {/if}
                        </small>
                      </span>
                    </button>
                    {@render reviewButton(
                      { language: code },
                      languageName(code),
                      "Study",
                      !summary.all.length,
                    )}
                  </li>
                {/each}
              </ul>
            </section>
            <ActivityHeatmap today={todayDate} reviews={lib.activity} {now} scope="global" />
          </div>
        {:else if section === "catalog"}
          <div class="catalog page-grid">
            <label class="field">
              <input
                class="catalog-search"
                type="search"
                aria-label="Search languages"
                placeholder="Search languages…"
                bind:value={catalogQuery}
              />
            </label>
            <p class="caption" role="status">
              {catalogRows.length}
              {catalogRows.length === 1 ? "language" : "languages"}
            </p>
            <ul class="plain-list" role="list">
              {#each catalogRows as entry (entry.code)}
                {const added = $derived(
                  languages.includes(entry.code) || lib.deckLanguageCodes.has(entry.code),
                )}
                <li>
                  <button
                    class="quiet catalog-row"
                    disabled={added || busy}
                    onclick={() =>
                      save(
                        () => service.addLanguage(entry.code),
                        () => openLanguage(entry.code),
                      )}
                  >
                    {@render flag(entry.code)}
                    <span class="catalog-meta">
                      <strong>{entry.name}</strong><small>{entry.autonym}</small>
                    </span>
                    {#if added}
                      <small class="catalog-added">{@render icon("check")} Added</small>
                    {:else}<small>Add</small>{/if}
                  </button>
                </li>
              {:else}
                <li class="empty">No matching languages.</li>
              {/each}
            </ul>
          </div>
        {:else if overview}
          <div class="language-overview page-grid">
            {#if lib.languageConflicts.has(language)}
              <p class="pf-notice warning">
                {`More than one note in Flashcards/Languages/ uses the code ${language}.`}
              </p>
            {/if}
            {#if languageSearchOpen}
              <div class="searchbar scoped-search">
                <input
                  class="language-search-input"
                  type="search"
                  aria-label={`Search words in ${languageName(language)}`}
                  placeholder={`Find a word in ${languageName(language)}…`}
                  bind:value={languageQuery}
                />
                <button class="quiet icon" aria-label="Close search" onclick={toggleLanguageSearch}>
                  {@render icon("close")}
                </button>
              </div>
            {/if}
            {@render studyCard(overview, { language }, languageName(language), "Study all")}
            {#if languageSearchOpen && languageQuery.trim()}
              <section class="panel-section" aria-label="Matching words">
                <h2>Matching words</h2>
                <ul class="plain-list" role="list">
                  {#each languageMatches as { item, front: word, back: meaning } (item.card.id)}
                    <li>
                      <button class="quiet search-result" onclick={() => findWord(item)}>
                        <span><strong>{word}</strong><small>{meaning}</small></span>
                        <small>{deckNames.get(item.card.deck)}</small>
                        {@render icon("chevron")}
                      </button>
                    </li>
                  {:else}
                    <li class="empty">No matching words.</li>
                  {/each}
                </ul>
              </section>
            {:else}
              <section class="panel-section" aria-label="Topics">
                <div class="toolbar">
                  <h2>Topics</h2>
                  <div class="actions">
                    {#if languageDecks.length > 5}
                      <button
                        class="quiet topic-see-all"
                        aria-expanded={topicsExpanded}
                        onclick={() => (topicsExpanded = !topicsExpanded)}
                      >
                        {topicsExpanded
                          ? "Show less"
                          : `See all (${number.format(languageDecks.length)})`}
                      </button>
                    {/if}
                    {#if language}{@render addDeck(true)}{/if}
                  </div>
                </div>
                {#if languageDecks.length}
                  <ul class="plain-list" role="list">
                    {#each topicsExpanded ? languageDecks : languageDecks.slice(0, 5) as d (d.id)}
                      {const count = $derived(lib.study.get(d.id)?.cardCount ?? 0)}
                      {const available = $derived(deckQueues.get(d.id)?.all.length ?? 0)}
                      <li class="topic-row">
                        <button class="quiet topic-link" onclick={() => openDeck(d)}>
                          <span class="topic-icon">{@render icon("deck")}</span>
                          <span>
                            <strong>{d.name}</strong>
                            <small>{wordCount(count)}</small>
                          </span>
                          <small
                            class="topic-available"
                            title={available
                              ? `${number.format(available)} available to study`
                              : undefined}
                          >
                            {available ? number.format(available) : ""}
                          </small>
                          {@render icon("chevron")}
                        </button>
                      </li>
                    {/each}
                  </ul>
                {/if}
              </section>
              <ActivityHeatmap
                today={todayDate}
                reviews={lib.activity}
                {now}
                scope={{ language, ...languageWords }}
              />
            {/if}
          </div>
        {:else if section === "settings"}
          <div class="page-grid preferences">
            <section class="panel-section">
              <h2>Study defaults</h2>
              <form
                class="preference-rows study-defaults"
                onsubmit={(event) => {
                  event.preventDefault();
                  void saveDefaults();
                }}
              >
                <label>
                  New words per topic per day
                  <input
                    type="number"
                    min="0"
                    max={Number.MAX_SAFE_INTEGER}
                    bind:value={defaultNewPerDay}
                    disabled={reloading}
                    aria-invalid={!validLimit(defaultNewPerDay)}
                    oninput={() => (defaultsNotice = "")}
                    onchange={saveDefaults}
                    onkeydown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    required
                  />
                </label>
                <label>
                  Unlimited practice
                  <button
                    type="button"
                    class="practice-switch"
                    role="switch"
                    aria-label="Unlimited practice"
                    aria-checked={unlimited}
                    disabled={reloading}
                    onclick={() => {
                      if (!unlimited && !validLimit(defaultReviewPerDay))
                        defaultReviewPerDay = defaultProfile?.reviewPerDay ?? 100;
                      unlimited = !unlimited;
                      void saveDefaults();
                    }}
                  ></button>
                </label>
                {#if !unlimited}
                  <label>
                    Practice answers per topic per day
                    <input
                      type="number"
                      min="0"
                      max={Number.MAX_SAFE_INTEGER}
                      bind:value={defaultReviewPerDay}
                      disabled={reloading}
                      required
                      aria-invalid={!validLimit(defaultReviewPerDay)}
                      oninput={() => (defaultsNotice = "")}
                      onchange={saveDefaults}
                      onkeydown={(e) => {
                        if (e.key === "Enter") e.currentTarget.blur();
                      }}
                    />
                  </label>
                {/if}
              </form>
              <div class="settings-note caption">
                <span>Individual topics can override these defaults.</span>
                {#if invalidDefaults}<span class="problem" role="alert">
                    Enter a whole number of 0 or more.
                  </span>
                {:else if error}<button class="quiet" onclick={saveDefaults}>Retry save</button>
                {:else}<span role="status">{savingDefaults ? "Saving…" : defaultsNotice}</span>{/if}
              </div>
            </section>
            <AiSettings
              provider={chatGPT.provider}
              reason={chatGPT.reason}
              changed={(connected) => (aiConnected = connected)}
              welcome={() => showDialog("ai-welcome")}
            />
            <section class="panel-section">
              <h2>Data and maintenance</h2>
              <dl class="preference-rows">
                <div>
                  <dt>Data folder</dt>
                  <dd><code>Flashcards/</code></dd>
                </div>
                <div>
                  <dt>Local library index</dt>
                  <dd>
                    <button class="quiet reload" disabled={reloading || busy} onclick={reload}>
                      {reloading ? "Reloading…" : "Reload"}
                    </button>
                  </dd>
                </div>
              </dl>
              {#if reloadNotice && !reloading}<p class="caption" role="status">
                  {reloadNotice}
                </p>{/if}
            </section>
          </div>
        {/if}
        {#if topic && ready}
          <div class="page-grid topic-study">
            {@render studyCard(ready, { deckId: topic.id }, topic.name, "Study topic")}
            <div class="toolbar">
              <h2>
                <button
                  type="button"
                  class="quiet words-toggle"
                  aria-expanded={wordsExpanded}
                  aria-controls={topicWordsId}
                  onclick={() => {
                    wordsExpanded = !wordsExpanded;
                    browsePanel = undefined;
                  }}
                >
                  {@render icon("chevron")} Words
                  <span class="caption">
                    {number.format(lib.study.get(topic.id)?.cardCount ?? 0)}
                  </span>
                </button>
              </h2>
              <div class="actions">
                <button
                  class="quiet generate"
                  aria-label="Generate words"
                  onclick={(e) => openBulk(e.currentTarget)}
                >
                  {@render icon("sparkles")} Generate
                </button>
                <button onclick={(e) => editor(undefined, e.currentTarget)}>
                  {@render icon("add")} Add word
                </button>
              </div>
            </div>
            {#if bulkSummary?.topic === topic.id}
              <p class="caption" role="status">{bulkSummary.message}</p>
            {/if}
          </div>
        {/if}
        {#if topic}
          <div class="topic-vocabulary" id={topicWordsId} hidden={!wordsExpanded}>
            {#if wordsExpanded && pool.length}
              <div class="dictionary-tools">
                <div class="searchbar">
                  <label>
                    {@render icon("search")}
                    <input
                      type="search"
                      aria-label="Search vocabulary"
                      placeholder="Find a word…"
                      value={workspace.query}
                      oninput={(e) => searchCards(e.currentTarget.value)}
                    />
                  </label>
                  <div class="actions">
                    <button
                      class={["quiet", { active: filterCount > 0 }]}
                      data-browse="filter"
                      aria-label={filterCount ? `Filter (${filterCount})` : "Filter"}
                      aria-expanded={browsePanel === "filter"}
                      aria-controls={browsePanel === "filter" ? browseOptionsId : undefined}
                      onclick={() => toggleBrowse("filter")}
                    >
                      {@render icon("settings")}
                      <span>Filter</span>{filterCount ? ` (${filterCount})` : ""}
                    </button>
                    <button
                      class="quiet"
                      data-browse="sort"
                      aria-label="Sort"
                      aria-expanded={browsePanel === "sort"}
                      aria-controls={browsePanel === "sort" ? browseOptionsId : undefined}
                      onclick={() => toggleBrowse("sort")}
                    >
                      {@render icon("sort")}<span>Sort</span>
                    </button>
                  </div>
                  {#if browsePanel === "sort"}
                    <div
                      id={browseOptionsId}
                      class="context-panel sort-panel"
                      {@attach anchored}
                      role="group"
                      aria-label="Sort by"
                    >
                      <small>Sort by</small>
                      {#each vocabularySorts as key (key)}
                        <button
                          class="quiet"
                          aria-pressed={sortField === key}
                          onclick={() =>
                            applySort(key === "last" || key === "created" ? key + "-desc" : key)}
                        >
                          <span>
                            {#if sortField === key}{@render icon("check")}{/if}
                          </span>{sorts[key]}
                        </button>
                      {/each}
                      {#if sortField !== "default"}
                        <hr />
                        {#each directions as label, i}
                          {const value = $derived(sortField + (i ? "-desc" : ""))}
                          <button
                            class="quiet"
                            aria-pressed={workspace.sort === value}
                            onclick={() => applySort(value)}
                          >
                            <span>
                              {#if workspace.sort === value}{@render icon("check")}{/if}
                            </span>{label}
                          </button>
                        {/each}
                      {/if}
                    </div>
                  {:else if browsePanel === "filter"}
                    <div
                      id={browseOptionsId}
                      class="context-panel vocabulary-controls"
                      {@attach anchored}
                      role="group"
                      aria-label="Filter words"
                    >
                      <div class="toolbar">
                        <h3>Filter</h3>
                        <button class="quiet reset" onclick={clearFilters}>Reset</button>
                      </div>
                      <small>Learning status</small>
                      {#each learningStates as phase (phase)}
                        <label class="status-option">
                          <input
                            type="checkbox"
                            value={phase}
                            bind:group={workspace.filters.learning}
                            onchange={resetResults}
                          />
                          <i data-phase={phase}></i>{phases[phase]}
                          <small>
                            {number.format(
                              pool.filter((item) => learningState(item) === phase).length,
                            )}
                          </small>
                        </label>
                      {/each}
                      <hr />
                      <label class="status-option">
                        <input
                          type="checkbox"
                          checked={workspace.filters.due === "due"}
                          onchange={(e) => {
                            workspace.filters.due = e.currentTarget.checked ? "due" : "";
                            resetResults();
                          }}
                        />Due for review only
                      </label>
                      <details open={!!workspace.filters.due && workspace.filters.due !== "due"}>
                        <summary>More filters</summary>
                        <label class="field caption">
                          Due status
                          <select bind:value={workspace.filters.due} onchange={resetResults}>
                            <option value="">Any due status</option>
                            {#each dueStatuses as key (key)}
                              <option value={key}>{dueLabels[key]}</option>
                            {/each}
                          </select>
                        </label>
                        {#if categories.length}
                          <label class="field caption">
                            Category
                            <select bind:value={workspace.filters.category} onchange={resetResults}>
                              <option value="">All categories</option>
                              {#each categories as category (category)}
                                <option value={category}>{category}</option>
                              {/each}
                            </select>
                          </label>
                        {/if}
                        {#if tags.length}
                          <label class="field caption">
                            Tag
                            <select bind:value={workspace.filters.tag} onchange={resetResults}>
                              <option value="">All tags</option>
                              {#each tags as tag (tag)}
                                <option value={tag}>{tag}</option>
                              {/each}
                            </select>
                          </label>
                        {/if}
                      </details>
                      <button
                        class="primary"
                        onclick={() => {
                          browsePanel = undefined;
                          focus('[data-browse="filter"]');
                        }}
                      >
                        Done
                      </button>
                    </div>
                  {/if}
                </div>
                {#if workspace.search.trim() || filterCount}
                  <div class="dictionary-results toolbar caption">
                    <span role="status">
                      {number.format(matches.length)} of {wordCount(pool.length)}
                    </span>
                    {#if filterCount}<button class="quiet" onclick={clearFilters}>
                        Clear filters
                      </button>{/if}
                  </div>
                {/if}
              </div>
            {/if}
            {#if wordsExpanded && matches.length}
              <ul class="dictionary-list" role="list" aria-label="Words">
                {#each rows as { item, front: frontPreview, back: backPreview } (item.card.id)}
                  {const card = $derived(item.card)}
                  {const expandable = $derived(
                    !!(card.structured || card.example || card.exampleTranslation || card.hint),
                  )}
                  {const expanded = $derived(expandable && card.id === workspace.inspected)}
                  {#snippet wordColumns()}
                    <span class="dictionary-word">{frontPreview}</span>
                    <span class="dictionary-meaning">{backPreview}</span>
                    {#if expandable}{@render icon("chevron")}{:else}<span></span>{/if}
                  {/snippet}
                  <li>
                    <div class="word-item">
                      {#if expandable}
                        <button
                          class="quiet word-row"
                          aria-expanded={expanded}
                          data-card-id={card.id}
                          onclick={() => toggleWord(card.id)}
                        >
                          {@render wordColumns()}
                        </button>
                      {:else}
                        <div class="word-row" data-card-id={card.id} tabindex="-1">
                          {@render wordColumns()}
                        </div>
                      {/if}
                      <button
                        class="quiet icon word-edit"
                        aria-label={`Edit ${frontPreview}`}
                        {@attach iconTooltip}
                        onclick={(e) => editor(card, e.currentTarget)}
                      >
                        {@render icon("edit")}
                      </button>
                    </div>
                    {#if expanded}
                      <div class="word-details">
                        {#if card.structured}{@render meaningsDisplay(card)}{/if}
                        {#if (!card.structured && card.example) || card.exampleTranslation}
                          <p class="caption">Example</p>
                          {#if !card.structured && card.example}<CardMarkdown
                              source={card.example}
                            />{/if}
                          {#if card.exampleTranslation}<div class="caption">
                              <CardMarkdown source={card.exampleTranslation} />
                            </div>{/if}
                        {/if}
                        {#if card.hint}<p class="caption">Hint: {card.hint}</p>{/if}
                      </div>
                    {/if}
                  </li>
                {/each}
              </ul>
              {#if pageCount > 1}
                <div class="dictionary-more actions">
                  <button class="quiet" disabled={!page} onclick={() => changePage(page - 1)}>
                    Previous
                  </button>
                  <span class="caption">{page + 1} / {pageCount}</span>
                  <button
                    class="quiet"
                    disabled={page + 1 >= pageCount}
                    onclick={() => changePage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              {/if}
            {:else if wordsExpanded && pool.length}
              <p class="empty">No matching words.</p>
            {/if}
          </div>
        {/if}
      </section>
      <nav class="mobile-nav" aria-labelledby={`${sidebarId}-mobile`}>
        <span id={`${sidebarId}-mobile`} hidden>Navigation</span>
        {#each mobileSections as destination (destination)}
          <button
            class={[
              "quiet",
              {
                active:
                  section === destination || (destination === "home" && section === "language"),
              },
            ]}
            aria-current={section === destination ? "page" : undefined}
            aria-label={destination === "home" ? "Lexicon — Home" : sections[destination]}
            onclick={() => navigate(destination)}
          >
            {@render icon(destination)}
            {destination === "home" ? "Lexicon" : sections[destination]}
          </button>
        {/each}
      </nav>
    </div>
  {:else}
    <div class="single">
      {#if lib && !blocked && screen === "study"}
        <header class={["screen-bar", { "review-bar": screen === "study" }]}>
          {#if screen === "study"}
            <span>{sessionContext}</span>
          {/if}
          <button class="quiet" disabled={busy} onclick={leave}>
            {screen === "study" ? "End session" : "Cancel"}
          </button>
        </header>
      {/if}
      <div
        class={["single-scroll", { "review-scroll": screen === "study" && !discard && !blocked }]}
      >
        {#if error}<p class="problem pf-notice" role="alert" tabindex="-1">{error}</p>{/if}
        {#if blocked}
          <section class="sheet">
            <h1 tabindex="-1">Library unavailable</h1>
            <button class="reload" aria-disabled={reloading} onclick={() => !reloading && reload()}>
              Reload
            </button>
            {#if reloading}<p class="feedback loading" role="status">Reloading…</p>{/if}
          </section>
        {:else if lib === undefined}
          <div class="sheet">
            <p class="loading" role="status">Reading topics…</p>
          </div>
        {:else if !lib}
          <section class="sheet">
            <h1 tabindex="-1">Set up library</h1>
            <p>
              Set up once, on your first device. Words and study history are stored in Flashcards/.
            </p>
            <dl class="facts">
              <dt>New words per topic per day</dt>
              <dd>20</dd>
            </dl>
            <button
              class="primary"
              disabled={busy}
              onclick={() => save(() => service.init(systemZone()), list)}
            >
              {busy ? "Setting up…" : "Initialize library"}
            </button>
          </section>
        {:else}
          {@render studyContent()}
        {/if}
      </div>
    </div>
  {/if}
</main>

{#if dialog && lib}
  <Dialog
    {app}
    title={dialogTitle()}
    dismiss={requestDialogClose}
    restoreFocus={dialogTrigger}
    fallbackFocus={() => (screen === "list" ? main?.querySelector("h1") : undefined)}
  >
    {#if error && dialog !== "study-discard"}<p class="problem" role="alert">{error}</p>{/if}
    {#if discard || dialog === "study-discard"}
      <div class="actions">
        <button
          data-dialog-focus
          onclick={() => (dialog === "study-discard" ? closeDialog() : (discard = false))}
        >
          Stay
        </button>
        <button
          class="danger"
          onclick={() => {
            const endingStudy = dialog === "study-discard";
            closeDialog();
            if (endingStudy) {
              finishReview(true);
              void refresh();
            }
          }}
        >
          Leave
        </button>
      </div>
    {/if}
    <div class="dialog-draft" hidden={discard || dialog === "study-discard"}>
      {#if dialog === "study-options"}
        {@render studySetup()}
      {:else if dialog === "ai-welcome"}
        <p>
          Eligible Lexicon AI requests use your ChatGPT plan or available credits. You can review
          your usage and limits in ChatGPT settings.
        </p>
        <div class="actions">
          <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">
            Manage usage
          </a>
          <button class="primary" data-dialog-focus onclick={closeDialog}>Got it</button>
        </div>
      {:else if dialog === "generate" && bulkTarget}
        <TopicGeneration
          context={{
            language: bulkTarget.studyLanguage ?? bulkTarget.language ?? "",
            translationLanguage: defaultTranslation(bulkTarget),
            topic: bulkTarget.name,
            level: bulkTarget.level,
          }}
          languageName={languageName(bulkTarget.language ?? unassigned)}
          provider={aiConnected && bulkTarget.language ? chatGPT.provider : undefined}
          unavailable={chatGPT.reason ??
            (!bulkTarget.language
              ? "Move this topic to a language to generate vocabulary."
              : undefined)}
          vocabulary={aiVocabulary}
          saving={busy}
          bind:dirty={bulkDirty}
          persist={saveTopicSuggestions}
          close={closeDialog}
        />
      {:else if dialog === "rename" && renameTarget}
        {const source = $derived(renameTarget)}
        <form
          class="stack editor"
          onsubmit={(e) => {
            e.preventDefault();
            void save(() => service.renameTopic(source, name), closeDialog);
          }}
        >
          <label class="field">
            Name <input
              bind:value={name}
              maxlength="160"
              required
              disabled={busy}
              data-dialog-focus
            />
          </label>
          <button class="primary" disabled={busy || !name.trim()}>Save name</button>
        </form>
      {:else if dialog === "delete-vocabulary" && deleting}
        {const plan = $derived(deleting)}
        <p>
          {plan.target.type === "deck"
            ? `Move this topic and ${wordCount(plan.words.length)} to the vault trash.`
            : `Move “${markdownPreview(plan.target.front)}” to the vault trash.`} Study history is kept.
        </p>
        <div class="actions">
          <button disabled={busy} data-dialog-focus onclick={cancelVocabularyDeletion}>
            Cancel
          </button>
          <button
            class="danger"
            disabled={busy}
            onclick={() =>
              save(
                () => service.deleteVocabulary(plan.target, plan.words),
                () => {
                  if (plan.target.type === "deck" && workspace.topic === plan.target.id)
                    workspace.topic = undefined;
                  closeDialog();
                },
              )}
          >
            {busy ? "Deleting…" : plan.target.type === "deck" ? "Delete topic" : "Delete word"}
          </button>
        </div>
      {:else if dialog === "delete-language" && deletingLanguage}
        {const destination = $derived(deletingLanguage)}
        <p>The language will be removed from your library. Study history is kept.</p>
        {#if destination.topics.length}
          <label class="delete-confirmation">
            <input type="checkbox" bind:checked={confirmTopicDeletion} disabled={busy} />
            <span>
              Move all {number.format(destination.topics.length)}
              {destination.topics.length === 1 ? "topic" : "topics"} and
              {wordCount(destination.words.length)} in this language to the vault trash.
            </span>
          </label>
        {/if}
        <div class="actions">
          <button data-dialog-focus disabled={busy} onclick={closeDialog}> Cancel </button>
          <button
            class="danger"
            disabled={busy || (destination.topics.length > 0 && !confirmTopicDeletion)}
            onclick={() =>
              save(
                () => service.deleteLanguage(destination),
                () => {
                  closeDialog();
                  navigate("home");
                  workspaces[`:${destination.code}`] = newWorkspace();
                },
              )}
          >
            {busy ? "Deleting…" : "Delete language"}
          </button>
        </div>
      {:else if dialog === "limits" && editingLimits}
        {const destination = $derived(editingLimits)}
        <form
          class="stack editor"
          onsubmit={(e) => {
            e.preventDefault();
            void save(
              () =>
                service.setDeckLimits(destination, {
                  newPerDay: newPerDay ?? undefined,
                  reviewPerDay: reviewPerDay ?? undefined,
                }),
              closeDialog,
            );
          }}
        >
          <p>{destination.name}</p>
          <p>Leave a limit blank to use the default. Set it to 0 to pause that type of study.</p>
          <label class="field">
            New words per day
            <input
              type="number"
              min="0"
              max={Number.MAX_SAFE_INTEGER}
              placeholder={String(lib.profile.newPerDay)}
              bind:value={newPerDay}
              disabled={busy}
            />
          </label>
          <label class="field">
            Practice answers per day
            <input
              type="number"
              min="0"
              max={Number.MAX_SAFE_INTEGER}
              placeholder={lib.profile.reviewPerDay === undefined
                ? "Unlimited"
                : String(lib.profile.reviewPerDay)}
              bind:value={reviewPerDay}
              disabled={busy}
            />
          </label>
          <p>The practice limit counts answers after a word’s first answer.</p>
          <button class="primary" disabled={busy}>
            {busy ? "Saving…" : "Save limits"}
          </button>
        </form>
      {:else if dialog === "move" && movingDeck}
        {const source = $derived(movingDeck)}
        <form
          class="stack editor"
          onsubmit={(e) => {
            e.preventDefault();
            if (!moveTo || !languages.includes(moveTo)) return;
            const destination = moveTo;
            void save(
              () => service.moveDeck(source, destination),
              () => {
                closeDialog();
                if (languages.includes(language)) {
                  if (workspace.topic === source.id) workspace.topic = undefined;
                  list();
                } else openLanguage(destination);
              },
            );
          }}
        >
          <p>{source.name}</p>
          <label class="field">
            Destination language
            <select bind:value={moveTo} required disabled={busy}>
              <option value="">Choose a language</option>
              {#each languages.filter((code) => code && code !== language) as code (code)}
                <option value={code}>{languageName(code)}</option>
              {/each}
            </select>
          </label>
          <button class="primary" disabled={busy || !moveTo}>
            {busy ? "Saving…" : "Move topic"}
          </button>
        </form>
      {:else if dialog === "edit" && aiReview}
        <h3 class="ai-review-title" tabindex="-1" data-dialog-focus>Review suggestions</h3>
        <p class="caption">
          Choose {front.trim() ? "meanings" : "one word"}. Matching translations add synonyms and
          examples. Existing values are kept. Hints and example translations apply to the first
          meaning only.
        </p>
        {#if aiError}<p role="alert">{aiError}</p>{/if}
        <SuggestionReview
          suggestions={aiReview}
          vocabulary={[]}
          draft
          chooseWord={!front.trim()}
          disabled={busy}
          saving={busy}
          onCancel={() => {
            aiReview = undefined;
            aiError = "";
          }}
          onConfirm={saveSuggestions}
        />
      {:else if dialog === "deck" || dialog === "edit"}
        {#if dialog === "edit" && connectPanel}
          {#if !language}<p>Move this topic to a language to use AI.</p>
          {:else}
            <AiSettings
              provider={chatGPT.provider}
              reason={chatGPT.reason}
              changed={(value) => (aiConnected = value)}
              welcome={() =>
                (aiNotice =
                  "You’re using your ChatGPT plan or available credits. Manage usage in ChatGPT settings.")}
            />
          {/if}
          <button class="quiet" onclick={() => (connectPanel = false)}>Back to draft</button>
        {/if}
        <form
          class={["stack editor", { "word-editor": dialog === "edit" }]}
          onsubmit={(e) => {
            e.preventDefault();
            if (dialog === "deck") {
              let created: string | undefined;
              void save(
                async () => {
                  created = await service.deck(name, language);
                },
                () => {
                  closeDialog();
                  const createdDeck = lib?.decks.find((d) => d.id === created);
                  if (createdDeck) openDeck(createdDeck);
                  else list();
                },
              );
            } else {
              if (!validMeanings() || !front.trim() || aiRequest) return;
              const meanings = cleanedMeanings();
              const first = meanings[0];
              const structured =
                editing?.structured ||
                editing?.translation ||
                meanings.length > 1 ||
                first.translations.length > 1 ||
                first.examples.length > 1 ||
                first.context ||
                first.level;
              void save(
                () =>
                  service.card(
                    editingDeckId,
                    front,
                    first.translations[0],
                    editing,
                    language,
                    {
                      ...cardDetails,
                      example: editing?.structured
                        ? cardDetails.example
                        : (first.examples[0] ?? ""),
                    },
                    structured ? meanings : undefined,
                  ),
                closeDialog,
              );
            }
          }}
        >
          {#if dialog === "deck"}
            <p>{languageName(language)}</p>
            <label class="field">
              Topic name
              <input bind:value={name} maxlength="160" required disabled={busy} data-dialog-focus />
            </label>
          {:else}
            <p class="caption">{languageName(language)} · {deckNames.get(editingDeckId)}</p>
            <label class="field">
              Word or phrase
              <textarea
                bind:value={front}
                rows="1"
                maxlength="8000"
                required
                disabled={busy}
                data-dialog-focus></textarea>
            </label>
            {#snippet wordActions()}
              <div class="toolbar">
                <button
                  type="button"
                  class="quiet"
                  disabled={busy || editorMeanings.length >= meaningLimit}
                  onclick={addMeaning}
                >
                  {@render icon("add")}Add meaning
                </button>
                <button
                  type="button"
                  class="ai-fill"
                  disabled={busy ||
                    !!aiRequest ||
                    (!front.trim() && !back.trim()) ||
                    !translationLanguage.trim()}
                  onclick={() => generateAutocomplete(front.trim() ? "word" : "translation")}
                >
                  {@render icon("sparkles")}Fill with AI
                </button>
              </div>
              {#if aiConnected}
                <details>
                  <summary>Translation language: {translationLanguage}</summary>
                  <label class="field">
                    Translation language<input
                      bind:value={translationLanguage}
                      maxlength="128"
                      disabled={busy || !!aiRequest}
                    />
                  </label>
                </details>
                <small>
                  Using ChatGPT plan · <a
                    href="https://chatgpt.com/settings/usage"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Manage usage
                  </a>
                </small>
              {/if}
            {/snippet}
            {#snippet notes()}
              <label class="field">
                Example translation or note<textarea
                  bind:value={cardDetails.exampleTranslation}
                  rows="1"
                  maxlength="8000"
                  disabled={busy}></textarea>
              </label>
              <label class="field">
                Hint<textarea
                  rows="1"
                  bind:value={cardDetails.hint}
                  maxlength="8000"
                  disabled={busy}></textarea>
              </label>
            {/snippet}
            {#each editorMeanings as meaning, index (meaning.id)}
              <fieldset
                class={["meaning-fields", { "single-meaning": editorMeanings.length === 1 }]}
              >
                {#if editorMeanings.length > 1}<legend>Meaning {index + 1}</legend>{/if}
                <MeaningFields
                  editor
                  bind:meaning={editorMeanings[index]}
                  disabled={busy}
                  actions={editorMeanings.length === 1 ? wordActions : undefined}
                  extra={index === 0 ? notes : undefined}
                  populated={!index && !!(cardDetails.hint || cardDetails.exampleTranslation)}
                />
                {#if editorMeanings.length > 1}
                  {#if pendingRemoval === meaning.id}
                    <div class="actions">
                      <button type="button" onclick={() => (pendingRemoval = "")}>
                        Keep meaning
                      </button>
                      <button
                        type="button"
                        class="delete-link"
                        onclick={() => {
                          editorMeanings.splice(index, 1);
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
            {#if editorMeanings.length > 1}{@render wordActions()}{/if}
            {#if aiRequest}
              <div class="actions">
                <span role="status">Generating suggestions…</span><button
                  type="button"
                  onclick={cancelAi}
                >
                  Cancel generation
                </button>
              </div>
            {/if}
            {#if aiError}<p role="alert">{aiError}</p>{/if}
            {#if aiNotice}<p role="status">{aiNotice}</p>{/if}
          {/if}
          <div class="actions editor-footer">
            {#if dialog === "edit" && editing}
              {const card = $derived(editing)}
              <button
                type="button"
                class="quiet delete-link"
                disabled={busy}
                onclick={(e) => deleteVocabulary(card, e.currentTarget)}
              >
                Delete
              </button>
            {/if}
            <button type="button" disabled={busy} onclick={requestDialogClose}>Cancel</button>
            <button
              class="primary"
              disabled={busy ||
                !!aiRequest ||
                (dialog === "deck"
                  ? !name.trim()
                  : !languageDeckIds.has(editingDeckId) || !front.trim() || !validMeanings())}
            >
              {busy
                ? "Saving…"
                : dialog === "deck"
                  ? "Create topic"
                  : editing
                    ? "Save changes"
                    : "Add word"}
            </button>
          </div>
        </form>
      {/if}
    </div>
  </Dialog>
{/if}

{#snippet studySetup()}
  {#if options && optionQueue}
    <form class="study-setup" onsubmit={startConfiguredStudy}>
      <div>
        <p>{studyContext(options.scope, options.name)}</p>
        <p class="caption">
          {number.format(optionQueue.due.length)} to practice · {number.format(
            optionQueue.fresh.length,
          )} new
        </p>
      </div>
      <fieldset class="study-mode-choices" disabled={busy}>
        <legend>Mode</legend>
        <div class="setup-choices segments">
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
      <fieldset class="study-mode-choices" disabled={busy}>
        <legend>Direction</legend>
        <div class="setup-choices">
          {#each directionChoices as { value, label, description } (value)}
            <label class="mode-choice" title={description}>
              <span>{label}</span>
              {#if choices.direction === value}{@render icon("check")}{/if}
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
      <fieldset class="study-mode-choices" disabled={busy}>
        <legend>Vocabulary</legend>
        <div class="setup-choices">
          {#each vocabularyChoices as { value, label }}
            <label class="mode-choice">
              <span>{label}</span>
              <small>
                {number.format(
                  (value === "all"
                    ? optionQueue.all
                    : value === "scheduled"
                      ? optionQueue.due
                      : optionQueue.fresh
                  ).length,
                )}
              </small>
              {#if choices.vocabulary === value}{@render icon("check")}{/if}
              <input
                type="radio"
                name={`${libraryTitle}-vocabulary`}
                {value}
                aria-label={label}
                bind:group={choices.vocabulary}
              />
            </label>
          {/each}
        </div>
      </fieldset>
      <fieldset class="study-mode-choices" disabled={busy}>
        <legend>Session size</legend>
        <div class="setup-choices segments">
          {#each sessionSizes as value}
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
        <button type="button" disabled={busy} onclick={closeDialog}>Cancel</button>
        <button class="primary setup-start" disabled={busy || !configuredWords.length}>
          Study {wordCount(configuredWords.length)}
        </button>
      </div>
    </form>
  {/if}
{/snippet}
{#snippet studyContent()}
  {#if screen === "study" && current}
    <section class="practice">
      <div class="session-progress">
        <ProgressMeter fraction={practiced.size / sessionTotal} label="Session progress" />
        <p class="progress">
          <span>{number.format(practiced.size)} of {number.format(sessionTotal)} answered</span>
          <span>
            {practiced.has(current.card.id)
              ? "Repeat practice"
              : `${number.format(sessionTotal - practiced.size)} remaining`}
          </span>
        </p>
      </div>
      <p class="caption study-label">{sessionLabel}</p>
      <div class="study-body">
        {#key current.card.id}
          <div class="study">
            <p class="study-instruction caption">
              {reversed ? "Recall the word" : "Recall the meaning"}
            </p>
            <div class="study-prompt" role="heading" aria-level="1" tabindex="-1">
              <CardMarkdown
                source={reversed ? translationPrompt(current.card) : current.card.front}
              />
            </div>
            {#if typing && !intervals.length}
              <form
                id={`${libraryTitle}-typed-answer`}
                class="study-input"
                onsubmit={(e) => {
                  e.preventDefault();
                  void reveal(true);
                }}
              >
                <input
                  class="typed-answer"
                  aria-label="Your answer"
                  placeholder="Type your answer…"
                  autocomplete="off"
                  spellcheck={false}
                  bind:value={typedAnswer}
                />
              </form>
            {/if}
            {#if hint && !intervals.length}
              <div class="hint-area">
                <p class="hint-box">{hinted ? `Hint: ${hint}` : ""}</p>
                <button
                  class="quiet"
                  type="button"
                  aria-expanded={hinted}
                  onclick={(event) => {
                    hinted = !hinted;
                    if (typing) focus(".typed-answer", true);
                    else event.currentTarget.focus({ preventScroll: true });
                  }}
                >
                  {hinted ? "Hide hint" : "Show hint"}
                </button>
              </div>
            {/if}
            {#if intervals.length}
              <div class="study-answer" role="group" aria-label="Answer" tabindex="-1">
                {#if typing}
                  <p class="caption your-answer">Your answer: {typedAnswer.trim() || "—"}</p>
                  {#if typedAnswer.trim()}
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
                {#if hinted && hint}<p class="caption">Hint: {hint}</p>{/if}
                {#if current.card.structured}
                  <div class="entry-example">{@render meaningsDisplay(current.card)}</div>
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
            <button
              class="primary retry"
              disabled={busy}
              onclick={() => pending && rate(pending.rating)}
            >
              {busy ? "Saving…" : "Retry"} · {labels[pending.rating]}
            </button>
          {:else if intervals.length}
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
                  <small>≈ {duration(intervals[i])}</small>
                  <kbd aria-hidden="true">{i + 1}</kbd>
                </button>
              {/each}
            </div>
          {:else}
            <div class="answer-tools">
              {#if typing}
                <button
                  class="primary reveal"
                  type="submit"
                  form={`${libraryTitle}-typed-answer`}
                  disabled={previewing || busy}
                >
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
      <div class="study-footer">{@render undoButton()}</div>
    </section>
  {:else if screen === "done" && session}
    <section class="sheet session-summary">
      <div class={["complete-symbol", { early: endedEarly }]}>
        {@render icon(endedEarly ? "deck" : "check")}
      </div>
      <div>
        <h1 tabindex="-1">
          {endedEarly ? "Session ended" : "Session complete"}
        </h1>
        <p>{sessionContext}</p>
      </div>
      <dl class="session-metrics">
        <div>
          <dt>Words practiced</dt>
          <dd>{number.format(practiced.size)}</dd>
        </div>
        <div>
          <dt>New words introduced</dt>
          <dd>{number.format(introduced)}</dd>
        </div>
        <div>
          <dt>Study duration</dt>
          <dd>{elapsed < 60000 ? `${Math.floor(elapsed / 1000)} sec` : duration(elapsed)}</dd>
        </div>
      </dl>
      <button class="primary" disabled={busy} onclick={list}>Done</button>
    </section>
  {/if}
{/snippet}
