<script lang="ts">
  import { flushSync, onMount, tick } from "svelte";
  import { Notice, setTooltip, type App as ObsidianApp } from "obsidian";
  import {
    activeCards,
    languageDeletion,
    sameItem,
    studyProgress,
    StudyQueues,
    type StudyQueue,
    type Item,
    type Library,
    type LanguageDeletion,
    type StudyScope,
  } from "./library";
  import type { LibraryService } from "./library-service";
  import {
    Problem,
    languageCode,
    validLimit,
    type Card,
    type Deck,
    type Profile,
    type Review,
  } from "./codec";
  import { catalogByCode } from "./languages";
  import { ratings, type Grade } from "./scheduler";
  import ActivityHeatmap from "./ActivityHeatmap.svelte";
  import Icon from "./Icon.svelte";
  import StudySetup from "./StudySetup.svelte";
  import TopicLimits from "./TopicLimits.svelte";
  import StudyCard from "./StudyCard.svelte";
  import WordEditor from "./WordEditor.svelte";
  import { number, wordCount, duration } from "./format";
  import VocabularyList from "./VocabularyList.svelte";
  import SearchModal from "./SearchModal.svelte";
  import LanguagePicker from "./LanguagePicker.svelte";
  import ContextMenu from "./ContextMenu.svelte";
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
    filterVocabulary,
    indexVocabulary,
    vocabularyStatuses,
    sortVocabulary,
    vocabularyPageSize,
    vocabularySorts,
    type VocabularySort,
    type VocabularyStatus,
  } from "./vocabulary";
  import type { Suggestion } from "./meanings";
  import type { desktopChatGPT } from "./ai/desktop";
  import AiSettings from "./ai/AiSettings.svelte";
  import TopicGeneration from "./ai/TopicGeneration.svelte";
  import VocabularyImport from "./ai/VocabularyImport.svelte";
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
  const topicsTitle = `${libraryTitle}-topics`;
  const topicListId = `${libraryTitle}-topic-list`;
  const topicPreviewSize = 5;
  const sections = {
    home: "Home",
    settings: "Settings",
  };
  type Section = keyof typeof sections | "language";
  type Workspace = {
    topic?: string;
    inspected?: string;
    status: VocabularyStatus;
    sort: VocabularySort;
    page: number;
    scroll: number;
  };
  const newWorkspace = (): Workspace => ({
    status: "All",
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
  let narrow = $state(false);
  let drawerOpen = $state(false);
  let searchTrigger = $state.raw<HTMLButtonElement>();
  let topicsExpanded = $state(false);
  let workspaces = $state<Record<string, Workspace>>({ ":en": newWorkspace() });
  let workspace = $derived(workspaces[`:${language}`]);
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
    | { kind: "rename" | "limits" | "generate"; deck: Deck }
    | { kind: "import"; language: string }
    | { kind: "deck" | "study-discard" | "ai-welcome" | "add-language" };
  let dialog = $state.raw<DialogState>();
  const translationKey = (code: string) => `lexicon:translation-language:${code}`;
  const translationChoice = (value: unknown) =>
    catalogByCode.get(languageCode(value) ?? "")?.code ?? "";
  let preferredTranslation = $derived(
    dialog && language ? translationChoice(app.loadLocalStorage(translationKey(language))) : "",
  );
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
  let limitsDirty = $state(false);
  let defaultProfile = $state.raw<Profile>();
  let defaultNewPerDay = $state<number | null>(null);
  let defaultReviewPerDay = $state<number | null>(null);
  const practiceKey = "lexicon:last-finite-practice";
  let unlimited = $state(true);
  let savingDefaults = $state(false);
  let queuedDefaults = false;
  let defaultsNotice = $state("");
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
  let canDeleteLanguage = $derived(!!language && !lib?.languageConflicts.has(language));
  let topic = $derived.by(() =>
    section === "language" ? languageDecks.find((d) => d.id === workspace.topic) : undefined,
  );
  let deckNames = $derived(new Map(lib?.decks.map((d) => [d.id, d.name])));
  let pool = $derived(topic ? (lib?.study.get(topic.id)?.items ?? []) : []);
  let languageItems = $derived(
    lib?.items.filter(({ card }) => languageDeckIds.has(card.deck)) ?? [],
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
    () => new Set(workspace.status === "To practice" ? ready?.due.map(({ card }) => card.id) : []),
  );
  let matches = $derived(filterVocabulary(ordered, workspace.status, practiceIds));
  let filtered = $derived(workspace.status !== "All");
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
  function measureLayout({ width }: DOMRectReadOnly) {
    const next = width <= 600;
    if (next === narrow) return;
    const active = main?.ownerDocument.activeElement;
    if (active?.closest(".sidebar-clip, .sidebar-toggle, .drawer-toggle")) {
      focus(next ? ".drawer-toggle" : ".sidebar-toggle", true);
    }
    narrow = next;
    drawerOpen = false;
  }
  function openDrawer() {
    drawerOpen = true;
    focus(".drawer-close", true);
  }
  function closeDrawer() {
    drawerOpen = false;
    focus(".drawer-toggle", true);
  }
  function list() {
    drawerOpen = false;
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
    workspace.inspected = undefined;
    searchTrigger = undefined;
    section = destination;
    if (destination === "settings") readStudyDefaults();
    list();
  }
  function readStudyDefaults() {
    if (savingDefaults) return;
    defaultsNotice = "";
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
    if (language !== code) workspace.inspected = undefined;
    const key = `:${code}`;
    if (!workspaces[key]) workspaces[key] = newWorkspace();
    language = code;
    section = "language";
    searchTrigger = undefined;
    topicsExpanded = false;
    workspace.status = "All";
    if (deckId) {
      workspace.topic = deckId;
      resetResults();
    } else workspace.topic = undefined;
    list();
  }
  function openDeck(deck: Deck) {
    openLanguage(deck.language ?? unassigned, deck.id);
  }
  function showAllTopics() {
    topicsExpanded = true;
    focus(`#${topicListId} > li:nth-child(${topicPreviewSize + 1}) > button`);
  }
  function openSearch(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const trigger = event.currentTarget;
    flushSync(() => (searchTrigger = trigger));
  }
  function findWord(item: Item) {
    const destination = lib?.study.get(item.card.deck)?.deck;
    if (!destination) return;
    openDeck(destination);
    workspace.inspected = item.card.id;
    const index = matches.findIndex(({ item: row }) => row.card.id === item.card.id);
    workspace.page = Math.max(0, Math.floor(index / vocabularyPageSize));
    focus(`[data-card-id="${item.card.id}"]`);
  }
  function resetResults() {
    workspace.inspected = undefined;
    workspace.page = 0;
    workspace.scroll = 0;
  }
  function clearFilters() {
    workspace.status = "All";
    workspace.sort = "Default";
    resetResults();
    focus('.words-toolbar summary[aria-label="Filter"]');
  }
  function showDialog(next: DialogState, trigger?: HTMLElement) {
    const menu = trigger?.closest("details");
    if (!dialog) dialogTrigger = menu?.querySelector("summary") ?? trigger;
    if (menu) menu.open = false;
    error = "";
    dialog = next;
  }
  function openLanguagePicker(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const trigger = drawerOpen
      ? main?.querySelector<HTMLButtonElement>(".drawer-toggle")
      : event.currentTarget;
    drawerOpen = false;
    showDialog({ kind: "add-language" }, trigger ?? undefined);
  }
  function addLanguage(code: string) {
    return save(
      () => service.addLanguage(code),
      () => {
        closeDialog();
        openLanguage(code);
      },
    );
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
      ((dialog.kind === "generate" || dialog.kind === "import") && bulkDirty) ||
      (dialog.kind === "limits" && limitsDirty)
    )
      discard = true;
    else closeDialog();
  }
  function leave() {
    if (pending) showDialog({ kind: "study-discard" }, main?.querySelector(".retry") ?? undefined);
    else finishReview(true);
  }
  function editor(card: Card | undefined, trigger: HTMLElement) {
    if (!topic) return;
    rememberVocabularyScroll();
    showDialog({ kind: "edit", card, deckId: topic.id }, trigger);
  }
  function translationFor(deck?: Deck) {
    return preferredTranslation || translationChoice(deck?.answerLanguage);
  }
  function chooseTranslation(value: string) {
    if (!language || !catalogByCode.has(value)) return;
    app.saveLocalStorage(translationKey(language), value);
    preferredTranslation = value;
  }
  function openBulk(trigger: HTMLElement) {
    if (!topic || !chatGPT) return;
    bulkDirty = false;
    bulkSummary = undefined;
    showDialog({ kind: "generate", deck: topic }, trigger);
  }
  function openImport(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    bulkDirty = false;
    showDialog({ kind: "import", language }, event.currentTarget);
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
        return "Generate words";
      case "import":
        return "Import words";
      case "add-language":
        return "Add language";
      case "delete-language":
        return `Delete ${languageName(dialog.plan.code)}?`;
      case "delete-vocabulary":
        return dialog.target.type === "deck" ? `Delete ${dialog.target.name}?` : "Delete word?";
      case "rename":
        return "Rename topic";
      case "limits":
        return "Study limits";
      case "deck":
        return "New topic";
      case "edit":
        return dialog.card ? "Edit word" : "Add word";
    }
  }
  function editLimits(deck: Deck, trigger: HTMLElement) {
    limitsDirty = false;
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
      if (!data) drawerOpen = false;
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
      if (blocked) error = "";
      blocked = false;
    } catch (e) {
      if (token !== generation) return;
      blocked = true;
      drawerOpen = false;
      searchTrigger = undefined;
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
      if (!closed) new Notice("Library reloaded.");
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
  async function reveal() {
    if (!current || busy || previewing || answer.intervals.length) return;
    const entry = current;
    previewing = true;
    error = "";
    try {
      const values = await service.preview(entry.item);
      if (!closed && entry === current) {
        answer.intervals = values;
        focus(".study-answer", true);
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
    if (dialog || searchTrigger) return;
    if (drawerOpen && e.key === "Escape" && !e.defaultPrevented && !e.isComposing) {
      closeDrawer();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === "Escape" && screen === "study" && !busy && !e.isComposing) {
      leave();
      e.preventDefault();
      e.stopPropagation();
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
      void reveal();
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
    void chatGPT?.connection.status().then(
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
    };
  });
</script>

{#snippet searchButton()}
  <button class="quiet icon" aria-label="Search words" {@attach iconTooltip} onclick={openSearch}>
    <Icon name="search" />
  </button>
{/snippet}

{#snippet editWord(item: Item, name: string)}
  <button
    class="quiet icon word-edit"
    aria-label={`Edit ${name}`}
    {@attach iconTooltip}
    onclick={(e) => editor(item.card, e.currentTarget)}
  >
    <Icon name="edit" />
  </button>
{/snippet}

{#snippet vocabularyOption(label: string, selected: boolean, select: () => void)}
  <button class="quiet" aria-pressed={selected} onclick={select}>
    <span class="context-check" aria-hidden="true">
      {#if selected}<Icon name="check" />{/if}
    </span>
    <span class="context-label">{label}</span>
  </button>
{/snippet}

{#snippet vocabularyMenus()}
  <ContextMenu
    label={filtered ? "Filter (1)" : "Filter"}
    icon="sliders-horizontal"
    active={filtered}
  >
    {#snippet children(close)}
      {#each vocabularyStatuses as status (status)}
        {@render vocabularyOption(
          status === "All" ? "All words" : status,
          workspace.status === status,
          () => {
            workspace.status = status;
            resetResults();
            close();
          },
        )}
      {/each}
    {/snippet}
  </ContextMenu>
  <ContextMenu label="Sort" icon="arrow-down-up" active={workspace.sort !== "Default"}>
    {#snippet children(close)}
      {#each vocabularySorts as sort (sort)}
        {@render vocabularyOption(sort, workspace.sort === sort, () => {
          workspace.sort = sort;
          resetResults();
          close();
        })}
      {/each}
    {/snippet}
  </ContextMenu>
{/snippet}

{#snippet flag(code: string)}
  <span class="flag" aria-hidden="true">
    {#if catalogByCode.has(code)}{catalogByCode.get(code)?.flag}{:else}<Icon name="language" />{/if}
  </span>
{/snippet}

{#snippet reviewButton(scope: StudyScope, name: string, disabled: boolean, summaryLabel?: string)}
  <button
    class="primary"
    aria-label={`${summaryLabel ?? "Study"}: ${name}`}
    {disabled}
    onclick={(e) => configureStudy(scope, name, e.currentTarget)}
  >
    <Icon name="play" />
    Study
  </button>
{/snippet}

{#snippet topicOptions(d: Deck)}
  <ContextMenu label={`Topic options: ${d.name}`}>
    <button class="quiet" onclick={(e) => rename(d, e.currentTarget)}>
      <Icon name="edit" />
      <span class="context-label">Rename topic</span>
    </button>
    <button class="quiet" onclick={(e) => editLimits(d, e.currentTarget)}>
      <Icon name="sliders-horizontal" />
      <span class="context-label">Study limits</span>
    </button>
    <button class="quiet context-danger" onclick={(e) => deleteVocabulary(d, e.currentTarget)}>
      <Icon name="trash" />
      <span class="context-label">Delete topic</span>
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

{#snippet studySummary(
  library: Library,
  queue: StudyQueue,
  scope: StudyScope,
  name: string,
  label: string,
)}
  {const { introduced, total, fraction } = $derived(studyProgress(library, scope))}
  <section class="study-summary" aria-label="Study summary">
    <div class="study-summary-row">
      <dl class="study-metrics">
        <div>
          <dt class="caption">To practice</dt>
          <dd class="due-count">{number.format(queue.due.length)}</dd>
        </div>
        <div>
          <dt class="caption">New words</dt>
          <dd>{number.format(queue.fresh.length)}</dd>
        </div>
      </dl>
      {@render reviewButton(scope, name, !queue.all.length, label)}
    </div>
    <ProgressMeter {fraction} label="Introduced words" />
    <p class="caption">
      {number.format(introduced)} of {wordCount(total)} introduced
    </p>
  </section>
{/snippet}

{#snippet undoButton()}
  {#if answers.length && !pending}
    <button class="quiet undo-answer" disabled={busy || previewing} onclick={undoAnswer}>
      <Icon name="undo" /> Undo last answer
    </button>
  {/if}
{/snippet}

{#snippet addLanguageButton()}
  <button
    class="quiet icon"
    aria-label="Add language"
    aria-haspopup="dialog"
    {@attach iconTooltip}
    onclick={openLanguagePicker}
  >
    <Icon name="add" />
  </button>
{/snippet}

<main
  class="pf"
  bind:this={main}
  bind:contentRect={null, measureLayout}
  inert={!!(dialog || searchTrigger)}
  aria-hidden={dialog || searchTrigger ? true : undefined}
>
  {#if lib && queues && !blocked && screen === "list"}
    <div class={["pf-workspace", { narrow, "sidebar-collapsed": !narrow && sidebarCollapsed }]}>
      {#if !narrow}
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
      {/if}
      {#if drawerOpen}
        <div class="sidebar-backdrop" aria-hidden="true" onclick={closeDrawer}></div>
      {/if}
      <div class="sidebar-clip" hidden={narrow && !drawerOpen}>
        <nav
          class="sidebar"
          id={sidebarId}
          aria-labelledby={`${sidebarId}-label`}
          inert={narrow ? !drawerOpen : sidebarCollapsed}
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
            {#if narrow}
              <button
                class="quiet icon drawer-close"
                aria-label="Close sidebar"
                title="Close sidebar"
                onclick={closeDrawer}
              >
                <Icon name="close" />
              </button>
            {/if}
          </div>
          <div class="language-nav">
            <div class="language-nav-header">
              <span class="caption section-heading">Languages</span>
              {@render addLanguageButton()}
            </div>
            <div class="language-nav-list">
              {#each languages as code (code)}
                {const queue = $derived(queues.get({ language: code }))}
                {const count = $derived((code === unassigned ? queue.all : queue.due).length)}
                <button
                  class="nav-item"
                  aria-current={section === "language" && language === code ? "page" : undefined}
                  onclick={() => openLanguage(code)}
                >
                  {@render flag(code)}
                  <span>{languageName(code)}</span>
                  {#if count}<small
                      class="nav-count"
                      aria-label={`${number.format(count)} ${code === unassigned ? "available" : "to practice"}`}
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
              <Icon name="settings" />
              <span>Settings</span>
            </button>
          </div>
        </nav>
      </div>

      <section
        class="library"
        aria-labelledby={libraryTitle}
        inert={drawerOpen}
        aria-hidden={drawerOpen || undefined}
      >
        <header class="library-header">
          {#if topic}
            <button class="quiet topic-back" onclick={() => openLanguage(language)}>
              <Icon name="back" />
              {languageName(language)}
            </button>
          {/if}
          <div class={["toolbar", { "topic-title-row": topic }]}>
            <div class="page-heading">
              {#if narrow}
                <button
                  class="quiet icon drawer-toggle"
                  aria-label="Open sidebar"
                  aria-expanded={drawerOpen}
                  aria-controls={sidebarId}
                  title="Open sidebar"
                  onclick={openDrawer}
                >
                  <Icon name="sidebar" />
                </button>
              {/if}
              <h1 class="page-title" id={libraryTitle} tabindex="-1">
                {#if overview}
                  {@render flag(language)}
                {/if}
                {topic
                  ? topic.name
                  : section === "language"
                    ? languageName(language)
                    : sections[section]}
              </h1>
            </div>
            {#if topic || overview}
              <div class="actions">
                {#if overview}
                  {#if language}
                    <button
                      class="quiet import-action"
                      aria-label="Import words"
                      {@attach iconTooltip}
                      onclick={openImport}
                    >
                      <Icon name="file-up" /> <span>Import words</span>
                    </button>
                  {/if}
                  {@render searchButton()}
                  {#if canDeleteLanguage}
                    <ContextMenu label="Language options">
                      <button class="quiet context-danger" onclick={confirmDeleteLanguage}>
                        <Icon name="trash" />
                        <span class="context-label">Delete language</span>
                      </button>
                    </ContextMenu>
                  {/if}
                {:else if topic}
                  {@render topicOptions(topic)}
                {/if}
              </div>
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
            <section class="panel-section" aria-labelledby={myLanguagesTitle}>
              <div class="toolbar">
                <h2 id={myLanguagesTitle}>My languages</h2>
                {@render addLanguageButton()}
              </div>
              <ul class="plain-list" role="list">
                {#each languages as code (code)}
                  {const summary = $derived(queues.get({ language: code }))}
                  <li class="daily-entry">
                    <button
                      class="quiet list-row-link daily-language-link"
                      aria-label={languageName(code)}
                      onclick={() => openLanguage(code)}
                    >
                      {@render flag(code)}
                      <span class="list-row-label">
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
        {:else if overview}
          <div class="language-overview page-grid">
            {#if lib.languageConflicts.has(language)}
              <p class="pf-notice warning">
                {`More than one note in Flashcards/Languages/ uses the code ${language}.`}
              </p>
            {/if}
            {@render studySummary(lib, overview, { language }, languageName(language), "Study all")}
            <section class="panel-section" aria-labelledby={topicsTitle}>
              <div class="toolbar">
                <h2 id={topicsTitle} class="topics-heading">
                  Topics <small>{number.format(languageDecks.length)}</small>
                </h2>
                {#if language}
                  <button class="quiet icon" aria-label="Add topic" onclick={newDeck}>
                    <Icon name="add" />
                  </button>
                {/if}
              </div>
              {#if languageDecks.length}
                <ul id={topicListId} class="plain-list" role="list">
                  {#each topicsExpanded ? languageDecks : languageDecks.slice(0, topicPreviewSize) as d (d.id)}
                    {const count = $derived(lib?.study.get(d.id)?.cardCount ?? 0)}
                    {const due = $derived(queues.get({ deckId: d.id }).due.length)}
                    <li>
                      <button class="quiet list-row-link topic-link" onclick={() => openDeck(d)}>
                        <span class="list-row-label">
                          <strong>{d.name}</strong>
                          <small>{wordCount(count)}</small>
                        </span>
                        {#if due > 0}
                          <small class="due-count">{number.format(due)} to practice</small>
                        {/if}
                      </button>
                    </li>
                  {/each}
                </ul>
              {/if}
              {#if !topicsExpanded && languageDecks.length > topicPreviewSize}
                <button
                  class="quiet topic-see-all"
                  aria-controls={topicListId}
                  onclick={showAllTopics}
                >
                  See all topics
                </button>
              {/if}
            </section>
            <ActivityHeatmap
              today={todayDate}
              counts={studyActivityCounts(lib.activity, now, language)}
              scope={{ language }}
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
            {#if chatGPT}
              <AiSettings
                provider={chatGPT}
                changed={(connected) => (aiConnected = connected)}
                welcome={() => showDialog({ kind: "ai-welcome" })}
              />
            {/if}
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
            </section>
          </div>
        {/if}
        {#if topic && ready}
          <div class="page-grid topic-study">
            {@render studySummary(lib, ready, { deckId: topic.id }, topic.name, "Study topic")}
            {#if bulkSummary?.topic === topic.id}
              <p class="caption" role="status">{bulkSummary.message}</p>
            {/if}
            <div class="toolbar words-toolbar">
              <h2>
                Words
                <span class="caption">
                  {number.format(lib.study.get(topic.id)?.cardCount ?? 0)}
                </span>
              </h2>
              <div class="actions">
                {@render searchButton()}
                {@render vocabularyMenus()}
                {#if chatGPT}
                  <span class="words-toolbar-divider" aria-hidden="true"></span>
                  <button class="quiet generate-words" onclick={(e) => openBulk(e.currentTarget)}>
                    <Icon name="sparkles" /> Generate
                  </button>
                {/if}
                <button
                  class="quiet icon"
                  aria-label="Add word"
                  {@attach iconTooltip}
                  onclick={(e) => editor(undefined, e.currentTarget)}
                >
                  <Icon name="add" />
                </button>
              </div>
            </div>
          </div>
        {/if}
        {#if topic}
          <div class="topic-vocabulary">
            {#if filtered}
              <div class="dictionary-tools toolbar">
                <span class="caption" role="status">
                  {number.format(matches.length)} of {wordCount(pool.length)}
                </span>
                <button class="quiet" onclick={clearFilters}>Clear filters</button>
              </div>
            {/if}
            <VocabularyList
              {matches}
              emptyMessage={pool.length ? "No matching words." : "No words in this topic yet."}
              bind:page={workspace.page}
              bind:inspected={workspace.inspected}
            >
              {#snippet action({ item, front })}
                {@render editWord(item, front)}
              {/snippet}
            </VocabularyList>
          </div>
        {/if}
      </section>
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

{#if searchTrigger && (topic || overview) && !blocked && screen === "list"}
  <SearchModal
    {app}
    name={topic?.name ?? languageName(language)}
    items={topic ? pool : languageItems}
    locale={vocabularyLocale}
    topicName={topic ? undefined : (id) => deckNames.get(id)}
    trigger={searchTrigger}
    dismiss={() => (searchTrigger = undefined)}
  >
    {#snippet action({ item, front })}
      {#if topic}
        {@render editWord(item, front)}
      {:else}
        <button
          class="quiet icon word-open"
          aria-label={`Open ${front} in ${deckNames.get(item.card.deck)}`}
          {@attach iconTooltip}
          onclick={() => findWord(item)}
        >
          <Icon name="deck" />
        </button>
      {/if}
    {/snippet}
  </SearchModal>
{/if}

{#if dialog && lib}
  {const endingStudy = $derived(dialog.kind === "study-discard")}
  <Dialog
    {app}
    title={dialogTitle(dialog)}
    variant={wordDraft ? "editor" : undefined}
    dismiss={requestDialogClose}
    restoreFocus={dialogTrigger}
    fallbackFocus={() => (screen === "list" ? main?.querySelector("h1") : undefined)}
  >
    {#if error && !endingStudy}<p class="problem" role="alert">{error}</p>{/if}
    {#if dialog.kind === "add-language"}
      <LanguagePicker addedCodes={lib.languageCodes} {busy} add={addLanguage} />
    {/if}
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
    <div class="dialog-draft" hidden={discard || endingStudy || dialog.kind === "add-language"}>
      {#if dialog.kind === "study-options" && queues}
        <StudySetup
          context={studyContext(dialog.scope, dialog.name)}
          queue={queues.get(dialog.scope)}
          initial={lastChoices}
          {busy}
          cancel={closeDialog}
          start={startConfiguredStudy}
        />
      {:else if dialog.kind === "ai-welcome" && chatGPT}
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
        {const importLanguage = $derived(dialog.language)}
        <p class="import-language">{@render flag(importLanguage)} {languageName(importLanguage)}</p>
        {#if chatGPT && !aiConnected}
          <p>Connect ChatGPT in Settings to import vocabulary from images, PDF or TXT.</p>
        {/if}
        {#if blocked}<button disabled={reloading} onclick={reload}>Reload library</button>{/if}
        <VocabularyImport
          provider={aiConnected ? chatGPT : undefined}
          {lib}
          language={importLanguage}
          languageName={languageName(importLanguage)}
          {translationFor}
          {chooseTranslation}
          {createTopic}
          persist={(cards) => save(() => service.importCards(importLanguage, cards))}
          saving={busy || blocked}
          bind:dirty={bulkDirty}
          close={requestDialogClose}
          open={(destination) => {
            closeDialog();
            openDeck(destination);
          }}
        />
      {:else if dialog.kind === "generate" && chatGPT}
        {const bulkTarget = $derived(dialog.deck)}
        {const code = $derived(bulkTarget.language ?? unassigned)}
        <p class="generation-context">
          {@render flag(code)} <strong>{languageName(code)} · {bulkTarget.name}</strong>
        </p>
        <TopicGeneration
          context={{
            language: bulkTarget.studyLanguage ?? bulkTarget.language ?? "",
            topic: bulkTarget.name,
            level: bulkTarget.level,
          }}
          translationLanguage={translationFor(bulkTarget)}
          {chooseTranslation}
          provider={aiConnected && bulkTarget.language ? chatGPT : undefined}
          unavailable={!bulkTarget.language
            ? "Word generation is unavailable for unassigned topics."
            : undefined}
          vocabulary={aiVocabulary}
          saving={busy}
          bind:dirty={bulkDirty}
          persist={saveTopicSuggestions}
          cancelSetup={requestDialogClose}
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
        <TopicLimits
          topic={destination}
          defaults={lib.profile}
          {busy}
          bind:dirty={limitsDirty}
          cancel={requestDialogClose}
          persist={(limits) => save(() => service.setDeckLimits(destination, limits), closeDialog)}
        />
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
        {const wordTopic = $derived(languageDecks.find((d) => d.id === deckId))}
        <WordEditor
          bind:this={wordEditor}
          {discard}
          editing={card}
          topic={wordTopic}
          {language}
          languageName={languageName(language)}
          translationLanguage={translationFor(wordTopic)}
          {chooseTranslation}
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
          {#if practiced.has(current.item.card.id)}<span>Repeat practice</span>{/if}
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
