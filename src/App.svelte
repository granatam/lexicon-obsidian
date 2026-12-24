<script lang="ts">
  import { flushSync, onMount, tick } from "svelte";
  import { setTooltip, type App as ObsidianApp } from "obsidian";
  import {
    activeCards,
    languageDeletion,
    sameItem,
    StudyQueues,
    type StudyQueue,
    type Item,
    type Library,
    type LanguageDeletion,
    type StudyScope,
  } from "./library";
  import type { LibraryService } from "./library-service";
  import { Problem, languageTag, type Card, type Deck, type Profile, type Review } from "./codec";
  import { catalogByCode, searchLanguages } from "./languages";
  import { ratings, type Grade } from "./scheduler";
  import ActivityHeatmap from "./ActivityHeatmap.svelte";
  import Icon from "./Icon.svelte";
  import StudySetup from "./StudySetup.svelte";
  import StudyCard from "./StudyCard.svelte";
  import WordEditor from "./WordEditor.svelte";
  import { number, wordCount, duration } from "./format";
  import WordDetails from "./WordDetails.svelte";
  import Disclosure from "./Disclosure.svelte";
  import ContextMenu from "./ContextMenu.svelte";
  import { anchored } from "./popover";
  import Dialog from "./Dialog.svelte";
  import ProgressMeter from "./ProgressMeter.svelte";
  import {
    defaultSessionOptions,
    initialWords,
    nextEntry,
    snapshotEntries,
    type Answer,
    type StudyPreferences,
    type SessionEntry,
    type SessionOptions,
  } from "./study-session";
  import { markdownPreview } from "./card-markdown";
  import { cardsStudiedToday, localDay, studyActivityCounts, currentStreak } from "./activity";
  import {
    emptyFilters,
    indexVocabulary,
    vocabularyStatuses,
    matchVocabulary,
    sortVocabulary,
    vocabularyPageSize,
    vocabularySorts,
    type VocabularyFilters,
    type VocabularySort,
  } from "./vocabulary";
  import type { Suggestion } from "./meanings";
  import type { desktopChatGPT } from "./ai/desktop";
  import AiSettings from "./ai/AiSettings.svelte";
  import TopicGeneration from "./ai/TopicGeneration.svelte";
  import AiImport from "./ai/AiImport.svelte";
  import NewTopic from "./NewTopic.svelte";
  interface Props {
    app: ObsidianApp;
    chatGPT: ReturnType<typeof desktopChatGPT>;
    service: LibraryService;
    studyPreferences: StudyPreferences;
    target: HTMLElement;
  }

  let { app, chatGPT, service, studyPreferences, target }: Props = $props();
  const libraryTitle = $props.id();
  const sidebarId = `${libraryTitle}-sidebar`;
  const myLanguagesTitle = `${libraryTitle}-languages`;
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
    filters: VocabularyFilters;
    sort: VocabularySort;
    page: number;
    scroll: number;
  };
  const newWorkspace = (): Workspace => ({
    query: "",
    filters: { ...emptyFilters },
    sort: "Default",
    page: 0,
    scroll: 0,
  });
  const unassigned = "";
  const languageNames = new Intl.DisplayNames(["en"], { type: "language" });
  const locale = "en";
  const collator = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  const messages = {
    changed: "Data changed. Reopen to use the latest version.",
    missing: "Missing profile. Wait for Sync or restore a backup.",
    invalid: "Invalid or unsupported data. Check the source.",
    duplicate: "Duplicate name or conflicting ID.",
    busy: "A save is in progress.",
  };
  const systemZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
  let lib = $state.raw<Library | null>();
  let section: Section = $state("home");
  let language = $state("en");
  let sidebarCollapsed = $state(false);
  let sidebarLabel = $derived(sidebarCollapsed ? "Show sidebar" : "Hide sidebar");
  let catalogQuery = $state("");
  let catalogRows = $derived(searchLanguages(catalogQuery));
  let search = $state<Workspace>();
  let previousScroll = 0;
  let searchInput = $state<HTMLInputElement>();
  let topicsExpanded = $state(false);
  let wordsExpanded = $state(false);
  const browsePanels = ["filter", "sort"] as const;
  let browsePanel = $state<"filter" | "sort">();
  let workspaces = $state<Record<string, Workspace>>({ ":en": newWorkspace() });
  let workspace = $derived(search ?? workspaces[`:${language}`]);
  let showVocabulary = $derived(!!search || wordsExpanded);
  type WordDialog = { kind: "edit"; deckId: string; card?: Card };
  // Keep the original target through rescans. Saves compare it with the live vault.
  type DialogState =
    | WordDialog
    | { kind: "study-options"; scope: StudyScope; name: string }
    | { kind: "delete-language"; plan: LanguageDeletion }
    | {
        kind: "delete-vocabulary";
        target: Card | Deck;
        words: readonly Card[];
        editor?: WordDialog;
      }
    | { kind: "rename" | "move" | "limits" | "generate"; deck: Deck }
    | { kind: "deck" | "study-discard" | "ai-welcome" | "import" };
  let dialog = $state.raw<DialogState>();
  let wordDraft = $derived(
    dialog?.kind === "edit"
      ? dialog
      : dialog?.kind === "delete-vocabulary"
        ? dialog.editor
        : undefined,
  );
  let dialogTrigger = $state.raw<HTMLElement>();
  let name = $state(""),
    error = $state("");
  let wordEditor = $state<WordEditor>();
  let aiConnected = $state(false);
  let bulkDirty = $state(false);
  let bulkSummary = $state.raw<{ topic: string; message: string }>();
  let confirmTopicDeletion = $state(false);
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
  let lastChoices = $state.raw(defaultSessionOptions);
  let current = $state.raw<SessionEntry>();
  const blankAnswer = (): Answer => ({ typed: "", hinted: false, intervals: [] });
  let answer = $state(blankAnswer());
  let pending = $state.raw<Review>();
  let busy = $state(false),
    reloading = $state(false),
    previewing = $state(false),
    blocked = $state(false),
    discard = $state(false);
  type SavedAnswer = SessionEntry & { event: Review; answer: Answer };
  let answers = $state.raw<readonly SavedAnswer[]>([]);
  let practiced = $derived(new Set(answers.map(({ item }) => item.card.id)));
  let introduced = $derived(answers.filter(({ event }) => event.previousEventId === null).length);
  let summary = $state.raw<{ early: boolean; elapsed: number }>();
  let screen = $derived(!session ? "list" : summary ? "done" : "study");
  let now = $state(0),
    generation = 0,
    dirty = false,
    closed = false;
  let main = $state<HTMLElement>();
  const languageName = (code: string) =>
    code
      ? (lib?.languages.get(code)?.name ??
        catalogByCode.get(code)?.name ??
        languageNames.of(code) ??
        code)
      : "Unassigned";
  let languages = $derived.by(() => {
    if (!lib) return [];
    const codes = lib.languageCodes;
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
      introduced += study.items.filter((item) => item.state).length;
    }
    return { total, introduced };
  });
  let canDeleteLanguage = $derived(!!language && !lib?.languageConflicts.has(language));
  let topic = $derived.by(() =>
    section === "language" ? languageDecks.find((d) => d.id === workspace.topic) : undefined,
  );
  let deckNames = $derived(new Map(lib?.decks.map((d) => [d.id, d.name])));
  let pool = $derived(
    topic
      ? (lib?.study.get(topic.id)?.items ?? [])
      : search
        ? (lib?.items.filter(({ card }) => languageDeckIds.has(card.deck)) ?? [])
        : [],
  );
  let aiVocabulary = $derived(
    lib && dialog?.kind === "generate"
      ? activeCards(lib, language).flatMap((card) =>
          card.meanings.map((meaning) => ({ ...meaning, word: card.front })),
        )
      : [],
  );
  let vocabularyLocale = $derived(language || locale);
  let vocabularyCollator = $derived(
    new Intl.Collator(vocabularyLocale, { sensitivity: "base", numeric: true }),
  );
  let vocabulary = $derived(indexVocabulary(pool, vocabularyLocale));
  let ordered = $derived(sortVocabulary(vocabulary, workspace.sort, vocabularyCollator));
  let practiceIds = $derived.by(
    () =>
      new Set(
        workspace.filters.status === "To practice"
          ? (ready ?? overview)?.due.map(({ card }) => card.id)
          : [],
      ),
  );
  let matches = $derived(
    matchVocabulary(ordered, workspace.query, workspace.filters, vocabularyLocale, practiceIds),
  );
  let pageCount = $derived(Math.max(1, Math.ceil(matches.length / vocabularyPageSize)));
  let page = $derived(Math.min(workspace.page, pageCount - 1));
  let rows = $derived(matches.slice(page * vocabularyPageSize, (page + 1) * vocabularyPageSize));
  function applySort(value: VocabularySort) {
    workspace.sort = value;
    resetResults();
    browsePanel = undefined;
    focus('[data-browse="sort"]');
  }
  let filterCount = $derived(
    Number(workspace.filters.status !== "All") + Number(!!workspace.filters.topic),
  );
  let queues = $derived(lib ? new StudyQueues(lib, now) : undefined);
  let todayDate = $derived(lib ? localDay(lib.profile.day, now) : "");
  let homeActivity = $derived(
    lib && section === "home" ? studyActivityCounts(lib.activity, now) : new Map<string, number>(),
  );
  let streak = $derived(todayDate ? currentStreak(homeActivity, todayDate) : 0);
  let ready = $derived(topic ? queues?.get({ deckId: topic.id }) : undefined);
  let sessionQueue = $derived(session && queues?.get(session.scope));
  let sessionTotal = $derived(session?.entries.length ?? 1);
  let sessionContext = $derived(session && studyContext(session.scope, session.name));
  let typing = $derived(session?.choices.mode === "type");
  function studyContext(scope: StudyScope, fallback: string) {
    if ("language" in scope) return `${languageName(scope.language)} · All topics`;
    const source = lib?.study.get(scope.deckId)?.deck;
    if (!source) return fallback;
    return `${languageName(source.language ?? unassigned)} · ${source.name}`;
  }
  let overview = $derived.by(() =>
    !topic && section === "language" ? queues?.get({ language }) : undefined,
  );
  function problem(e: unknown) {
    return e instanceof Problem ? messages[e.code] + " " + e.path : "Could not access vault files.";
  }
  function focus(selector = "h2", preventScroll = false) {
    void tick().then(() => {
      main?.querySelector<HTMLElement>(selector)?.focus({ preventScroll });
    });
  }
  function list() {
    const scroll = session?.originScroll ?? (topic ? workspace.scroll : 0);
    if (section === "language" && lib && !languages.includes(language)) {
      section = "home";
    }
    summary = undefined;
    session = undefined;
    answers = [];
    current = undefined;
    pending = undefined;
    answer = blankAnswer();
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
    search = undefined;
    section = destination;
    if (destination === "catalog") catalogQuery = "";
    if (destination === "settings") readStudyDefaults();
    list();
  }
  function openLanguageCatalog() {
    navigate("catalog");
    focus(".catalog-search");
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
    search = undefined;
    topicsExpanded = false;
    wordsExpanded = false;
    workspace.filters = { ...emptyFilters };
    if (deckId) {
      workspace.topic = deckId;
      resetResults();
    } else workspace.topic = undefined;
    list();
  }
  function openDeck(deck: Deck) {
    openLanguage(deck.language ?? unassigned, deck.id);
  }
  function openSearch() {
    previousScroll = main?.querySelector(".library")?.scrollTop ?? 0;
    browsePanel = undefined;
    // Focus within the tap handler so iOS can present the software keyboard.
    flushSync(() => {
      search = {
        ...newWorkspace(),
        topic: topic?.id,
        filters: { ...workspace.filters },
        sort: workspace.sort,
      };
    });
    main?.querySelector(".library")?.scrollTo(0, 0);
    searchInput?.focus({ preventScroll: true });
  }
  function closeSearch() {
    browsePanel = undefined;
    search = undefined;
    void tick().then(() => {
      const library = main?.querySelector(".library");
      library?.querySelector<HTMLElement>(".search-button")?.focus({ preventScroll: true });
      library?.scrollTo(0, previousScroll);
    });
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
    if (search) main?.querySelector(".library")?.scrollTo(0, 0);
  }
  function clearFilters() {
    workspace.filters = { ...emptyFilters };
    workspace.sort = "Default";
    resetResults();
    if (!browsePanel) focus('[data-browse="filter"]');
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
  function showDialog(next: DialogState, trigger?: HTMLElement) {
    const menu = trigger?.closest("details");
    if (!dialog) dialogTrigger = menu?.querySelector("summary") ?? trigger;
    if (menu) menu.open = false;
    error = "";
    dialog = next;
  }
  function newDeck(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    name = "";
    showDialog({ kind: "deck" }, event.currentTarget);
  }
  async function createTopic(title: string, code: string) {
    const created = await save(() => service.deck(title, code));
    return blocked ? undefined : created;
  }
  function confirmDeleteLanguage(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    if (!lib) return;
    const plan = languageDeletion(lib, language);
    if (!plan) return;
    confirmTopicDeletion = false;
    showDialog({ kind: "delete-language", plan }, event.currentTarget);
  }
  function rename(deck: Deck, trigger: HTMLElement) {
    name = deck.name;
    showDialog({ kind: "rename", deck }, trigger);
  }
  function deleteVocabulary(target: Card | Deck, trigger: HTMLElement) {
    showDialog(
      {
        kind: "delete-vocabulary",
        target,
        editor: wordDraft,
        words:
          target.type === "card"
            ? [target]
            : (lib?.cards.filter((c) => c.deck === target.id) ?? []),
      },
      trigger,
    );
  }
  function cancelVocabularyDeletion() {
    if (wordDraft) showDialog(wordDraft);
    else closeDialog();
  }
  function closeDialog() {
    dialog = undefined;
    discard = false;
    error = "";
  }
  function requestDialogClose() {
    if (busy) return;
    if (!dialog) return;
    if (dialog.kind === "delete-vocabulary") return cancelVocabularyDeletion();
    if (
      (dialog.kind === "edit" && wordEditor?.hasChanges()) ||
      (dialog.kind === "deck" && name.trim()) ||
      (dialog.kind === "rename" && name !== dialog.deck.name) ||
      (dialog.kind === "move" && moveTo) ||
      ((dialog.kind === "generate" || dialog.kind === "import") && bulkDirty) ||
      (dialog.kind === "limits" &&
        (newPerDay !== (dialog.deck.limits.newPerDay ?? null) ||
          reviewPerDay !== (dialog.deck.limits.reviewPerDay ?? null)))
    )
      discard = true;
    else closeDialog();
  }
  function moveDeck(deck: Deck, trigger: HTMLElement) {
    moveTo = "";
    showDialog({ kind: "move", deck }, trigger);
  }
  function leave() {
    if (pending) showDialog({ kind: "study-discard" }, main?.querySelector(".retry") ?? undefined);
    else finishReview(true);
  }
  function editor(card: Card | undefined, trigger: HTMLElement) {
    if (!topic) return;
    rememberVocabularyScroll();
    browsePanel = undefined;
    showDialog({ kind: "edit", card, deckId: topic.id }, trigger);
  }
  function defaultTranslation(deck?: Deck) {
    return deck?.answerLanguage ?? languageTag(navigator.language) ?? "en";
  }
  function openBulk(trigger: HTMLElement) {
    if (!topic) return;
    bulkDirty = false;
    bulkSummary = undefined;
    showDialog({ kind: "generate", deck: topic }, trigger);
  }
  function openImport(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    bulkDirty = false;
    showDialog({ kind: "import" }, event.currentTarget);
  }
  async function saveTopicSuggestions(selected: Suggestion[]) {
    if (dialog?.kind !== "generate") return;
    const { id, language } = dialog.deck;
    const result = await save(() => service.saveGenerated(id, language ?? unassigned, selected));
    if (!result || blocked || closed) return;
    const summary = `${result.added} added, ${result.updated} updated, ${result.duplicates} duplicates skipped.`;
    if (result.incomplete)
      return `Could not finish saving. ${summary} Retry the remaining selection.`;
    bulkSummary = { topic: id, message: summary };
    closeDialog();
  }
  function dialogTitle(dialog: DialogState) {
    if (discard) return "Discard changes?";
    switch (dialog.kind) {
      case "study-options":
        return "Study session";
      case "ai-welcome":
        return "You’re using your ChatGPT plan";
      case "study-discard":
        return "Leave without confirming this answer?";
      case "generate":
        return "Generate topic vocabulary";
      case "import":
        return "Import with AI";
      case "delete-language":
        return `Delete ${languageName(dialog.plan.code)}?`;
      case "delete-vocabulary":
        return dialog.target.type === "deck" ? `Delete ${dialog.target.name}?` : "Delete word?";
      case "rename":
        return "Rename topic";
      case "limits":
        return "Study limits";
      case "move":
        return "Move topic";
      case "deck":
        return "New topic";
      case "edit":
        return dialog.card ? "Edit word" : "Add word";
    }
  }
  function editLimits(deck: Deck, trigger: HTMLElement) {
    newPerDay = deck.limits.newPerDay ?? null;
    reviewPerDay = deck.limits.reviewPerDay ?? null;
    showDialog({ kind: "limits", deck }, trigger);
  }
  function advance() {
    current = session && sessionQueue && nextEntry(session, sessionQueue, practiced);
    answer = blankAnswer();
    if (current) {
      void tick().then(() => {
        const pane = main?.querySelector(".review-scroll");
        if (pane) pane.scrollTop = 0;
        focus(typing ? ".typed-answer" : ".study-prompt", true);
      });
    } else finishReview(practiced.size < sessionTotal);
  }
  function finishReview(early: boolean, notice = "") {
    if (!session || !answers.length) {
      list();
      error = notice;
      return;
    }
    summary = { early, elapsed: Math.max(0, service.now() - session.started) };
    current = undefined;
    pending = undefined;
    discard = false;
    error = notice;
    focus("h1");
  }
  function configureStudy(scope: StudyScope, name: string, trigger: HTMLElement) {
    if (!lib) return;
    rememberVocabularyScroll();
    now = service.now();
    showDialog({ kind: "study-options", scope, name }, trigger);
  }
  async function startConfiguredStudy(selected: SessionOptions) {
    if (dialog?.kind !== "study-options" || busy) return;
    const { scope, name } = dialog;
    busy = true;
    error = "";
    try {
      await refresh();
      if (closed || blocked || !queues) return;
      const entries = snapshotEntries(
        initialWords(queues.get(scope), selected),
        selected.direction,
      );
      if (!entries.length) return;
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
      const previous = lib;
      lib = data;
      const item = current?.item;
      if (
        screen === "study" &&
        session &&
        item &&
        !pending &&
        (!data ||
          data.profile.fingerprint !== previous?.profile.fingerprint ||
          !sessionQueue?.all.some((i) => sameItem(item, i)))
      ) {
        finishReview(true, messages.changed);
      }
      if (section === "language" && !languages.includes(language) && screen === "list") {
        navigate("home");
      }
      if (workspace.filters.topic && !languageDeckIds.has(workspace.filters.topic))
        workspace.filters.topic = "";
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
  async function save<T>(action: () => Promise<T>, after?: () => void) {
    if (busy) return;
    busy = true;
    generation++;
    error = "";
    try {
      const result = await action();
      await refresh(true);
      if (closed) return;
      if (blocked && dialog?.kind === "import") return result;
      if (!blocked) after?.();
      else if (screen === "study" && answers.length && !pending) {
        finishReview(true, error);
        focus(".reload");
      } else {
        dialog = undefined;
        summary = undefined;
        session = undefined;
        current = undefined;
        focus(".reload");
      }
      return result;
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
    if (!current || busy || previewing || answer.intervals.length) return;
    const entry = current;
    previewing = true;
    error = "";
    try {
      const values = await service.preview(entry.item);
      if (!closed && entry === current) {
        answer.intervals = values;
        await tick();
        const revealed = main?.querySelector<HTMLElement>(".study-answer");
        const rating = main?.querySelector<HTMLButtonElement>(".grades button");
        const viewport = main?.querySelector(".review-scroll")?.getBoundingClientRect();
        const rect = rating?.getBoundingClientRect();
        const visible =
          rect && viewport && rect.top >= viewport.top && rect.bottom <= viewport.bottom;
        (keyboard && visible ? rating : revealed)?.focus({ preventScroll: true });
      }
    } catch {
      if (!closed && entry === current) error = messages.invalid;
    } finally {
      previewing = false;
    }
  }
  function rate(grade: Grade) {
    if (busy || !lib || !current || !session || !answer.intervals.length || blocked) return;
    const { item, direction } = current;
    const scope = session.scope;
    const event =
      pending ??
      service.prepare(lib, item, grade, session.id, {
        mode: session.choices.mode,
        direction,
      });
    pending = event;
    void save(async () => {
      await service.commit(item, event, scope);
      answers = [...answers, { item, direction, event, answer }];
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
        const live = lib?.study
          .get(last.item.card.deck)
          ?.items.find((item) => sameItem(last.item, item));
        if (!live) {
          finishReview(true, messages.changed);
          return;
        }
        current = { item: live, direction: last.direction };
        answer = last.answer;
        focus(".study-answer");
      },
    );
  }
  function keyboard(e: KeyboardEvent) {
    if (dialog) return;
    if (e.key === "Escape" && screen === "list" && search && !browsePanel && !e.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      closeSearch();
      return;
    }
    if (e.key === "Escape" && screen === "study" && !busy && !e.isComposing) {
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
      !answer.intervals.length &&
      (!(e.target instanceof Element) || !e.target.closest("button:not(.reveal)"))
    ) {
      e.preventDefault();
      e.stopPropagation();
      void reveal(true);
    }
    if (answer.intervals.length && /^[1-4]$/.test(e.key)) {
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
        !main?.ownerDocument.getElementById(browseOptionsId)?.contains(event.target) &&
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
        if (
          lib &&
          (todayDate !== lib.day || lib.profile.day.resolvedOptions().timeZone !== systemZone())
        ) {
          changed();
        }
      }
    }, 10000);
    void chatGPT.provider?.connection.status().then(
      (status) => {
        if (!closed) aiConnected = status.connected;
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
      generation++;
      clearInterval(clock);
      clearTimeout(timer);
      target.removeEventListener("pf-refresh", changed);
      target.removeEventListener("keydown", keyboard);
      target.ownerDocument.removeEventListener("pointerdown", dismissOutside);
      target.ownerDocument.removeEventListener("focusin", dismissOutside);
    };
  });
</script>

{#snippet browseButtons(iconOnly = false)}
  {#each browsePanels as panel}
    {const filtering = $derived(panel === "filter")}
    {const label = $derived(
      filtering ? (filterCount ? `Filter (${filterCount})` : "Filter") : "Sort",
    )}
    <button
      class={[
        "quiet",
        { icon: iconOnly, active: filtering ? filterCount > 0 : workspace.sort !== "Default" },
      ]}
      data-browse={panel}
      aria-label={label}
      aria-expanded={browsePanel === panel}
      aria-controls={browsePanel === panel ? browseOptionsId : undefined}
      {@attach (button) => setTooltip(button, label)}
      onclick={() => toggleBrowse(panel)}
    >
      <Icon name={filtering ? "settings" : "sort"} />
      {#if !iconOnly}<span>{label}</span>{/if}
    </button>
  {/each}
{/snippet}

{#snippet browseOptions()}
  {#if browsePanel === "sort"}
    <div
      id={browseOptionsId}
      class="context-panel sort-panel"
      {@attach anchored}
      role="group"
      aria-label="Sort by"
    >
      <small>Sort by</small>
      {#each vocabularySorts as sort (sort)}
        <button
          class="quiet"
          aria-pressed={workspace.sort === sort}
          onclick={() => applySort(sort)}
        >
          <span>
            {#if workspace.sort === sort}<Icon name="check" />{/if}
          </span>{sort}
        </button>
      {/each}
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
      <label class="field">
        Status
        <select bind:value={workspace.filters.status} onchange={resetResults}>
          {#each vocabularyStatuses as status (status)}
            <option>{status}</option>
          {/each}
        </select>
      </label>
      {#if !topic}
        <label class="field">
          Topic
          <select bind:value={workspace.filters.topic} onchange={resetResults}>
            <option value="">All topics</option>
            {#each languageDecks as deck (deck.id)}
              <option value={deck.id}>{deck.name}</option>
            {/each}
          </select>
        </label>
      {/if}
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
{/snippet}

{#snippet flag(code: string)}
  <span class="flag" aria-hidden="true">
    {#if catalogByCode.has(code)}{catalogByCode.get(code)?.flag}{:else}<Icon name="language" />{/if}
  </span>
{/snippet}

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
  <ContextMenu label={`Topic options: ${d.name}`}>
    <button class="quiet" onclick={(e) => rename(d, e.currentTarget)}>Rename topic</button>
    <button class="quiet" onclick={(e) => editLimits(d, e.currentTarget)}>Study limits</button>
    <button class="quiet" onclick={(e) => moveDeck(d, e.currentTarget)}>Move topic</button>
    <button class="quiet" onclick={(e) => deleteVocabulary(d, e.currentTarget)}>
      Delete topic
    </button>
  </ContextMenu>
{/snippet}

{#snippet workload(summary: StudyQueue)}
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

{#snippet studyCard(summary: StudyQueue, scope: StudyScope, name: string, label: string)}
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
      <Icon name="undo" /> Undo last answer
    </button>
  {/if}
{/snippet}

<main class="pf" bind:this={main} inert={!!dialog} aria-hidden={dialog ? true : undefined}>
  {#if lib && queues && !blocked && screen === "list"}
    <div class={["pf-workspace", { "sidebar-collapsed": sidebarCollapsed }]}>
      <button
        class="quiet icon sidebar-toggle"
        aria-label={sidebarLabel}
        aria-expanded={!sidebarCollapsed}
        aria-controls={sidebarId}
        title={sidebarLabel}
        onclick={() => (sidebarCollapsed = !sidebarCollapsed)}
      >
        <Icon name="sidebar" />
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
              <span class="brand-mark"><Icon name="home" /></span>Lexicon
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
                onclick={openLanguageCatalog}
              >
                <Icon name="add" />
              </button>
            </div>
            <div class="language-nav-list">
              {#each languages as code (code)}
                {const count = $derived(queues.get({ language: code }).all.length)}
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
              <Icon name="settings" /> Settings
            </button>
          </div>
        </nav>
      </div>

      <section class="library" aria-labelledby={libraryTitle}>
        <header class="library-header">
          {#if search}
            <div class="searchbar" role="search">
              <div class="search-field">
                <Icon name="search" />
                <input
                  id={libraryTitle}
                  bind:this={searchInput}
                  type="search"
                  enterkeyhint="search"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck="false"
                  aria-label={`Search words in ${topic?.name ?? languageName(language)}`}
                  placeholder="Word or translation"
                  bind:value={workspace.query}
                  oninput={resetResults}
                  onkeydown={(e) => {
                    if (e.key === "Enter" && !e.isComposing)
                      main
                        ?.querySelector<HTMLElement>(".cancel-search")
                        ?.focus({ preventScroll: true });
                  }}
                />
                {#if workspace.query}
                  <button
                    class="quiet icon clear-search"
                    aria-label="Clear search"
                    onclick={() => {
                      workspace.query = "";
                      resetResults();
                      searchInput?.focus();
                    }}
                  >
                    <Icon name="close" />
                  </button>
                {/if}
              </div>
              <button class="quiet cancel-search" onclick={closeSearch}>Cancel</button>
            </div>
          {:else}
            {#if section === "catalog"}
              <button class="quiet" onclick={() => navigate("home")}>
                <Icon name="back" /> Home
              </button>
            {/if}
            {#if topic}
              <button class="quiet topic-back" onclick={() => openLanguage(language)}>
                <Icon name="back" />
                {languageName(language)}
              </button>
            {/if}
            <div class="toolbar">
              <h1 class="page-title" id={libraryTitle} tabindex="-1">
                {#if overview}
                  <span class="language-mark">{@render flag(language)}</span>
                {:else if topic}
                  <span class="topic-icon"><Icon name="deck" /></span>
                {/if}
                {topic
                  ? topic.name
                  : section === "language"
                    ? languageName(language)
                    : sections[section]}
              </h1>
              {#if topic || overview}
                <div class="actions">
                  <button
                    class="icon search-button"
                    aria-label="Search words"
                    {@attach iconTooltip}
                    onclick={openSearch}
                  >
                    <Icon name="search" />
                  </button>
                  {#if topic}
                    {@render topicOptions(topic)}
                  {:else if canDeleteLanguage}
                    <ContextMenu label="Language options">
                      <button class="quiet" onclick={confirmDeleteLanguage}>
                        Delete language
                      </button>
                    </ContextMenu>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}
        </header>
        {#if error && !dialog}<p class="problem pf-notice" role="alert">{error}</p>{/if}
        {#if lib.warnings}
          <p class="pf-notice warning">
            Check for duplicate, missing or out-of-order records: {lib.warnings}
          </p>
        {/if}
        {#if section === "home"}
          <div class="home page-grid">
            <section class="panel-section" aria-labelledby={myLanguagesTitle}>
              <div class="actions">
                <h2 id={myLanguagesTitle}>My languages</h2>
                <button
                  class="quiet icon"
                  aria-label="Add language"
                  {@attach iconTooltip}
                  onclick={openLanguageCatalog}
                >
                  <Icon name="add" />
                </button>
              </div>
              <ul class="plain-list" role="list">
                {#each languages as code (code)}
                  {const summary = $derived(queues.get({ language: code }))}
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
            <ActivityHeatmap
              today={todayDate}
              counts={homeActivity}
              scope={{ studiedToday: cardsStudiedToday(lib.activity, todayDate, now), streak }}
            />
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
                {const added = $derived(lib.languageCodes.has(entry.code))}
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
                      <small class="catalog-added"><Icon name="check" /> Added</small>
                    {:else}<small>Add</small>{/if}
                  </button>
                </li>
              {:else}
                <li class="empty">No matching languages.</li>
              {/each}
            </ul>
          </div>
        {:else if overview && !search}
          <div class="language-overview page-grid">
            {#if lib.languageConflicts.has(language)}
              <p class="pf-notice warning">
                {`More than one note in Flashcards/Languages/ uses the code ${language}.`}
              </p>
            {/if}
            {@render studyCard(overview, { language }, languageName(language), "Study all")}
            <section class="panel-section" aria-label="Topics">
              <div class="toolbar">
                <h2>Topics</h2>
                <div class="actions">
                  {#if aiConnected && chatGPT.provider && language}
                    <button class="quiet" onclick={openImport}>Import with AI</button>
                  {/if}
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
                  {#if language}
                    <button
                      class="quiet icon"
                      aria-label="Add topic"
                      {@attach iconTooltip}
                      onclick={newDeck}
                    >
                      <Icon name="add" />
                    </button>
                  {/if}
                </div>
              </div>
              {#if languageDecks.length}
                <div class="plain-list" role="list">
                  {#snippet topicRows(decks: Deck[])}
                    {#each decks as d (d.id)}
                      {const count = $derived(lib?.study.get(d.id)?.cardCount ?? 0)}
                      {const available = $derived(queues.get({ deckId: d.id }).all.length)}
                      <div class="topic-row" role="listitem">
                        <button class="quiet topic-link" onclick={() => openDeck(d)}>
                          <span class="topic-icon"><Icon name="deck" /></span>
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
                          <Icon name="chevron" />
                        </button>
                      </div>
                    {/each}
                  {/snippet}
                  {@render topicRows(languageDecks.slice(0, 5))}
                  {#if languageDecks.length > 5}
                    <Disclosure expanded={topicsExpanded}>
                      {@render topicRows(languageDecks.slice(5))}
                    </Disclosure>
                  {/if}
                </div>
              {/if}
            </section>
            <ActivityHeatmap
              today={todayDate}
              counts={studyActivityCounts(lib.activity, now, language)}
              scope={{ language, ...languageWords }}
            />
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
              welcome={() => showDialog({ kind: "ai-welcome" })}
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
        {#if topic && ready && !search}
          <div class="page-grid topic-study">
            {@render studyCard(ready, { deckId: topic.id }, topic.name, "Study topic")}
            <div class="topic-word-actions">
              <button onclick={(e) => openBulk(e.currentTarget)}>
                <Icon name="sparkles" /> Generate words
              </button>
              <button onclick={openImport}>
                <Icon name="file-upload" /> Import words
              </button>
            </div>
            {#if bulkSummary?.topic === topic.id}
              <p class="caption" role="status">{bulkSummary.message}</p>
            {/if}
            <div class="toolbar words-toolbar">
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
                  <Icon name="chevron" /> Words
                  <span class="caption">
                    {number.format(lib.study.get(topic.id)?.cardCount ?? 0)}
                  </span>
                </button>
              </h2>
              <div class="actions">
                {#if wordsExpanded}{@render browseButtons(true)}{/if}
                <button
                  class="quiet icon"
                  aria-label="Add word"
                  {@attach iconTooltip}
                  onclick={(e) => editor(undefined, e.currentTarget)}
                >
                  <Icon name="add" />
                </button>
              </div>
              {#if wordsExpanded}{@render browseOptions()}{/if}
            </div>
          </div>
        {/if}
        {#if topic || search}
          {#key !!search}
            <Disclosure class="topic-vocabulary" id={topicWordsId} expanded={showVocabulary}>
              {#if search || filterCount}
                <div class="dictionary-tools toolbar">
                  <span class="caption" role="status">
                    {#if search}
                      {number.format(matches.length)} {matches.length === 1 ? "card" : "cards"}
                    {:else if filterCount}
                      {number.format(matches.length)} of {wordCount(pool.length)}
                    {/if}
                  </span>
                  {#if filterCount}<button class="quiet" onclick={clearFilters}>
                      Clear filters
                    </button>{/if}
                  {#if search}
                    <div class="actions">{@render browseButtons()}</div>
                    {@render browseOptions()}
                  {/if}
                </div>
              {/if}
              {#if matches.length}
                <ul class="dictionary-list" role="list" aria-label="Words">
                  {#each rows as { item, front: frontPreview, back: backPreview } (item.card.id)}
                    {const card = $derived(item.card)}
                    {const expandable = $derived(
                      !!(card.structured || card.example || card.exampleTranslation || card.hint),
                    )}
                    {const expanded = $derived(expandable && card.id === workspace.inspected)}
                    {#snippet wordColumns()}
                      <span class="dictionary-word">
                        {frontPreview}
                        {#if !topic}<small>{deckNames.get(card.deck)}</small>{/if}
                      </span>
                      <span class="dictionary-meaning">{backPreview}</span>
                      {#if expandable}<Icon name="chevron" />{:else}<span></span>{/if}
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
                        {#if topic}
                          <button
                            class="quiet icon word-edit"
                            aria-label={`Edit ${frontPreview}`}
                            {@attach iconTooltip}
                            onclick={(e) => editor(card, e.currentTarget)}
                          >
                            <Icon name="edit" />
                          </button>
                        {:else}
                          <button
                            class="quiet icon word-edit"
                            aria-label={`Open ${frontPreview} in ${deckNames.get(card.deck)}`}
                            {@attach iconTooltip}
                            onclick={() => findWord(item)}
                          >
                            <Icon name="deck" />
                          </button>
                        {/if}
                      </div>
                      {#if expandable}
                        <WordDetails {card} {expanded} />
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
              {:else if !pool.length}
                <p class="empty">
                  {topic ? "No words in this topic yet." : "No words in this language yet."}
                </p>
              {:else}
                <p class="empty">No matching words.</p>
              {/if}
            </Disclosure>
          {/key}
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
            <Icon name={destination} />
            {destination === "home" ? "Lexicon" : sections[destination]}
          </button>
        {/each}
      </nav>
    </div>
  {:else}
    <div class="single">
      {#if lib && !blocked && screen === "study"}
        <header class="review-bar">
          <span>{sessionContext}</span>
          <button class="quiet" disabled={busy} onclick={leave}>End session</button>
        </header>
      {/if}
      <div class={["single-scroll", { "review-scroll": screen === "study" && !blocked }]}>
        {#if error}<p class="problem pf-notice" role="alert" tabindex="-1">{error}</p>{/if}
        {#if blocked}
          <section class="sheet">
            <h1 tabindex="-1">Library unavailable</h1>
            <button class="reload" aria-disabled={reloading} onclick={() => !reloading && reload()}>
              Reload
            </button>
            {#if reloading}<p class="loading" role="status">Reloading…</p>{/if}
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
          {@render studyContent(lib)}
        {/if}
      </div>
    </div>
  {/if}
</main>

{#if dialog && lib}
  {const endingStudy = $derived(dialog.kind === "study-discard")}
  <Dialog
    {app}
    title={dialogTitle(dialog)}
    dismiss={requestDialogClose}
    restoreFocus={dialogTrigger}
    fallbackFocus={() => (screen === "list" ? main?.querySelector("h1") : undefined)}
  >
    {#if error && !endingStudy}<p class="problem" role="alert">{error}</p>{/if}
    {#if discard || endingStudy}
      <div class="actions">
        <button data-dialog-focus onclick={() => (endingStudy ? closeDialog() : (discard = false))}>
          Stay
        </button>
        <button
          class="danger"
          onclick={() => {
            if (endingStudy) {
              finishReview(true);
              void refresh();
            }
            closeDialog();
          }}
        >
          Leave
        </button>
      </div>
    {/if}
    <div class="dialog-draft" hidden={discard || endingStudy}>
      {#if dialog.kind === "study-options" && queues}
        <StudySetup
          context={studyContext(dialog.scope, dialog.name)}
          queue={queues.get(dialog.scope)}
          initial={lastChoices}
          {busy}
          cancel={closeDialog}
          start={startConfiguredStudy}
        />
      {:else if dialog.kind === "ai-welcome"}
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
      {:else if dialog.kind === "import"}
        {#if aiConnected && chatGPT.provider && language}
          {#if blocked}<button disabled={reloading} onclick={reload}>Reload library</button>{/if}
          <AiImport
            provider={chatGPT.provider}
            {lib}
            languages={languages.filter(Boolean)}
            {languageName}
            initialLanguage={language}
            initialTopic={topic}
            {defaultTranslation}
            {createTopic}
            persist={(deck, code, cards) => save(() => service.importCards(deck, code, cards))}
            saving={busy || blocked}
            bind:dirty={bulkDirty}
            close={requestDialogClose}
            open={(destination) => {
              closeDialog();
              openDeck(destination);
              wordsExpanded = true;
            }}
          />
        {:else}
          <p>
            {chatGPT.reason ??
              (!language
                ? "Move this topic to a language to import vocabulary."
                : "Connect ChatGPT in Settings to import vocabulary.")}
          </p>
        {/if}
      {:else if dialog.kind === "generate"}
        {const bulkTarget = $derived(dialog.deck)}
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
      {:else if dialog.kind === "rename"}
        {const source = $derived(dialog.deck)}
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
      {:else if dialog.kind === "delete-vocabulary"}
        {const plan = $derived(dialog)}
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
      {:else if dialog.kind === "delete-language"}
        {const destination = $derived(dialog.plan)}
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
      {:else if dialog.kind === "limits"}
        {const destination = $derived(dialog.deck)}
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
      {:else if dialog.kind === "move"}
        {const source = $derived(dialog.deck)}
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
      {:else if dialog.kind === "deck"}
        <NewTopic
          bind:name
          language={languageName(language)}
          saving={busy}
          cancel={requestDialogClose}
          create={async () => {
            const created = await createTopic(name, language);
            if (!created) return;
            closeDialog();
            const createdDeck = lib?.decks.find((d) => d.id === created);
            if (createdDeck) openDeck(createdDeck);
            else list();
          }}
        />
      {/if}
      {#if wordDraft}
        {const { card, deckId } = $derived(wordDraft)}
        <WordEditor
          bind:this={wordEditor}
          editing={card}
          topic={languageDecks.find((d) => d.id === deckId)}
          {language}
          languageName={languageName(language)}
          initialTranslation={defaultTranslation(topic)}
          {chatGPT}
          bind:aiConnected
          {busy}
          id={service.id}
          persist={(content) =>
            save(() => service.card(deckId, content, card, language), closeDialog)}
          cancel={requestDialogClose}
          remove={deleteVocabulary}
          deleting={dialog.kind === "delete-vocabulary"}
        />
      {/if}
    </div>
  </Dialog>
{/if}

{#snippet studyContent(lib: Library)}
  {#if screen === "study" && current}
    <section class="practice">
      <div class="session-progress">
        <ProgressMeter fraction={practiced.size / sessionTotal} label="Session progress" />
        <p class="progress">
          <span>{number.format(practiced.size)} of {number.format(sessionTotal)} answered</span>
          <span>
            {practiced.has(current.item.card.id)
              ? "Repeat practice"
              : `${number.format(sessionTotal - practiced.size)} remaining`}
          </span>
        </p>
      </div>
      <StudyCard
        entry={current}
        {lib}
        {typing}
        bind:answer
        {pending}
        {busy}
        {previewing}
        {reveal}
        {rate}
      />
      <div class="study-footer">{@render undoButton()}</div>
    </section>
  {:else if summary}
    {const { early: endedEarly, elapsed } = $derived(summary)}
    <section class="sheet session-summary">
      <div class={["complete-symbol", { early: endedEarly }]}>
        <Icon name={endedEarly ? "deck" : "check"} />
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
