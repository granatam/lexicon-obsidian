<script lang="ts">
  import { onMount, tick } from "svelte";
  import { queue, same, type Item, type Library, type Service } from "./library";
  import { Problem, type Card, type Review } from "./codec";
  import CardMarkdown from "./CardMarkdown.svelte";
  import { ratings, type Grade } from "./scheduler";
  interface Props {
    service: Service;
    target: HTMLElement;
  }

  let { service, target }: Props = $props();
  const libraryTitle = $props.id();
  const labels = {
    again: "Again",
    hard: "Hard",
    good: "Good",
    easy: "Easy",
  };
  const messages = {
    changed: "Data changed. Reopen to use the latest version.",
    missing: "Missing profile. Wait for Sync or restore a backup.",
    invalid: "Invalid or unsupported data. Check the source.",
    duplicate: "Duplicate name or conflicting ID.",
    busy: "A save is in progress.",
  };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let lib: Library | null | undefined = $state();
  let screen: "list" | "deck" | "edit" | "study" | "done" = $state("list");
  let selected: string | undefined = $state();
  let inspected: string | undefined = $state();
  let query = $state("");
  let name = $state(""),
    front = $state(""),
    back = $state(""),
    error = $state(""),
    session = $state("");
  let editing: Card | undefined = $state();
  let current: Item | undefined = $state();
  let pending: Review | undefined = $state();
  let intervals: number[] = $state([]);
  let busy = $state(false),
    blocked = $state(false),
    discard = $state(false);
  let completed = $state(0),
    now = $state(0),
    generation = 0,
    dirty = false,
    closed = false;
  let main = $state<HTMLElement>();
  let deckSizes = $derived.by(() => {
    const sizes = new Map<string, number>();
    for (const { card } of lib?.items ?? []) sizes.set(card.deck, (sizes.get(card.deck) ?? 0) + 1);
    return sizes;
  });
  let deck = $derived(lib?.decks.find((d) => d.id === selected));
  let deckNames = $derived(new Map(lib?.decks.map((d) => [d.id, d.name])));
  let pool = $derived(lib?.items.filter((i) => !selected || i.card.deck === selected) ?? []);
  const searchText = (text: string) => text.normalize().toLocaleLowerCase("en");
  let matches = $derived.by(() => {
    const term = searchText(query.trim());
    if (!term) return pool;
    return pool.filter(({ card }) =>
      [card.front, card.back].some((s) => searchText(s).includes(term)),
    );
  });
  let detail = $derived(matches.find(({ card }) => card.id === inspected));
  let ready = $derived(
    lib && selected ? queue(lib, now, selected) : { due: [], fresh: [], all: [] },
  );
  let next = $derived(pool.find((i) => i.state && +i.state.dueAt > now)?.state?.dueAt);
  const status = (item: Item) =>
    !item.state ? "New" : +item.state.dueAt <= now ? "Due" : "Scheduled";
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
  function focus(selector = "h2") {
    void tick().then(() => {
      main?.querySelector<HTMLElement>(selector)?.focus();
    });
  }
  function list(id?: string, keepSelection = false) {
    if (!keepSelection) {
      inspected = undefined;
      query = "";
    }
    selected = id;
    if (keepSelection && !detail) inspected = undefined;
    screen = "list";
    current = undefined;
    pending = undefined;
    intervals = [];
    error = "";
    discard = false;
    focus(keepSelection && detail ? ".inspector" : "h1");
  }
  function inspect(id: string) {
    inspected = id;
    focus(".inspector");
  }
  function closeInspector() {
    const id = inspected;
    inspected = undefined;
    focus(id ? `[data-card-id="${id}"]` : "h1");
  }
  function newDeck() {
    name = "";
    screen = "deck";
    error = "";
    focus(".editor input");
  }
  function leave() {
    if (
      (screen === "edit" && (front !== (editing?.front ?? "") || back !== (editing?.back ?? ""))) ||
      pending
    ) {
      discard = true;
      focus(".confirmation button");
    } else list(selected, screen === "edit");
  }
  function editor(card?: Card) {
    editing = card;
    front = card?.front ?? "";
    back = card?.back ?? "";
    screen = "edit";
    error = "";
    focus("textarea");
  }
  function advance() {
    current = lib && selected ? queue(lib, now, selected).all[0] : undefined;
    intervals = [];
    screen = current ? "study" : "done";
    focus(current ? ".reveal" : "h1");
  }
  async function refresh(saved = false) {
    if (closed) return;
    dirty = false;
    const token = ++generation;
    try {
      const data = await service.scan();
      if (token !== generation) return;
      now = service.now();
      if (
        screen === "study" &&
        current &&
        !pending &&
        (!data ||
          data.profile.fingerprint !== lib?.profile.fingerprint ||
          !selected ||
          !queue(data, now, selected).all.some((i) => same(current!, i)))
      ) {
        list(selected);
        error = messages.changed;
      }
      lib = data;
      if (selected && !data?.decks.some((d) => d.id === selected) && screen !== "edit")
        selected = undefined;
      if (inspected && !detail && screen === "list") {
        const wasInInspector = main
          ?.querySelector(".inspector")
          ?.contains(target.ownerDocument.activeElement);
        inspected = undefined;
        if (wasInInspector) focus("h1");
      }
      if (blocked) error = "";
      blocked = false;
    } catch (e) {
      if (token !== generation) return;
      blocked = true;
      error = (saved ? "Saved locally. Reload required. " : "") + problem(e);
    }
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
      else {
        screen = "list";
        current = undefined;
      }
    } catch (e) {
      error = problem(e);
      if (pending) focus(".retry");
    } finally {
      busy = false;
      if (dirty && !pending && !blocked) void refresh();
    }
  }
  async function reveal() {
    if (!current || busy || intervals.length) return;
    const item = current;
    try {
      const values = await service.preview(item);
      if (item === current) {
        intervals = values;
        focus(".grades button");
      }
    } catch {
      error = messages.invalid;
    }
  }
  function rate(grade: Grade) {
    if (busy || !lib || !current || !intervals.length || blocked) return;
    const item = current;
    const event = pending ?? service.prepare(lib, item, grade, session);
    pending = event;
    void save(async () => {
      await service.commit(item, event);
      completed++;
      pending = undefined;
      current = undefined;
    }, advance);
  }
  function keyboard(e: KeyboardEvent) {
    if (
      screen !== "study" ||
      busy ||
      blocked ||
      discard ||
      e.repeat ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      pending
    )
      return;
    if (
      e.key === " " &&
      !intervals.length &&
      (!(e.target instanceof Element) || !e.target.closest("button:not(.reveal)"))
    ) {
      e.preventDefault();
      void reveal();
    }
    if (intervals.length && /^[1-4]$/.test(e.key)) {
      e.preventDefault();
      rate(ratings[Number(e.key) - 1]);
    }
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
        if (lib && lib.profile.day.format(now) !== lastDay) {
          lastDay = lib.profile.day.format(now);
          changed();
        }
      }
    }, 10000);
    let lastDay = "";
    void refresh();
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

{#snippet icon(name: "library" | "deck" | "add" | "search" | "close" | "back" | "edit" | "play")}
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    {#if name === "library"}
      <path d="M4 5h16M4 12h16M4 19h16" />
    {:else if name === "deck"}
      <rect x="7" y="3" width="13" height="16" rx="2" /><path d="M4 7v12a2 2 0 0 0 2 2h10" />
    {:else if name === "add"}
      <path d="M12 5v14M5 12h14" />
    {:else if name === "search"}
      <circle cx="10.5" cy="10.5" r="5.5" /><path d="m15 15 4 4" />
    {:else if name === "close"}
      <path d="m6 6 12 12M18 6 6 18" />
    {:else if name === "back"}
      <path d="m12 6-6 6 6 6M6 12h13" />
    {:else if name === "edit"}
      <path d="m14 6 4 4M4 20l5-1L20 8l-4-4L5 15z" />
    {:else}
      <path d="m9 5 10 7-10 7z" />
    {/if}
  </svg>
{/snippet}

<main class="pf" bind:this={main}>
  {#if lib && !blocked && screen === "list"}
    <div class={["workspace", { inspecting: detail }]}>
      <nav class="sidebar" aria-label="Decks">
        <div class="wordmark">{@render icon("deck")} Flashcards</div>
        <button
          class="nav-item"
          aria-current={!selected ? "page" : undefined}
          onclick={() => list()}
        >
          {@render icon("library")} <span>All cards</span>
        </button>
        <div class="nav-heading">
          Decks
          <button class="icon quiet" aria-label="New deck" title="New deck" onclick={newDeck}>
            {@render icon("add")}
          </button>
        </div>
        {#each lib.decks as d (d.id)}
          <button
            class="nav-item"
            aria-current={d.id === selected ? "page" : undefined}
            onclick={() => list(d.id)}
          >
            {@render icon("deck")} <span title={d.name}>{d.name}</span>
            <small>{deckSizes.get(d.id) ?? 0}</small>
          </button>
        {/each}
      </nav>

      <section class="library" aria-labelledby={libraryTitle}>
        <nav class="mobile-nav" aria-label="Decks">
          <select
            aria-label="Deck"
            value={selected ?? ""}
            onchange={(e) => list(e.currentTarget.value || undefined)}
          >
            <option value="">All cards</option>
            {#each lib.decks as d (d.id)}<option value={d.id}>{d.name}</option>{/each}
          </select>
          <button class="icon" aria-label="New deck" title="New deck" onclick={newDeck}>
            {@render icon("add")}
          </button>
        </nav>
        <header class="library-header">
          <div class="toolbar">
            <h1 id={libraryTitle} tabindex="-1">{deck?.name ?? "Vocabulary"}</h1>
            <div class="actions">
              {#if deck}
                <button onclick={() => editor()}>
                  {@render icon("add")}
                  Add card
                </button>
              {/if}
              {#if ready.all.length}
                <button
                  class="primary"
                  onclick={() => {
                    session = service.id();
                    completed = 0;
                    advance();
                  }}
                >
                  {@render icon("play")}
                  Start review
                </button>
              {/if}
            </div>
          </div>
          {#if pool.length}
            <div class="counts">
              {#if deck}
                <span><b>{ready.due.length}</b> Due now</span>
                <span><b>{ready.fresh.length}</b> New</span>
              {/if}
              <span><b>{pool.filter((i) => i.state).length}</b> Practiced</span>
              {#if deck && !ready.all.length && next}
                <span>Next review: {next.toLocaleString()}</span>
              {/if}
            </div>
          {/if}
        </header>
        {#if error}<p class="problem notice" role="alert">{error}</p>{/if}
        {#if lib.warnings}
          <p class="problem notice">
            Check for duplicate, missing or out-of-order records: {lib.warnings}
          </p>
        {/if}
        {#if pool.length || query}
          <div class="searchbar">
            <label>
              {@render icon("search")}
              <input
                type="search"
                aria-label="Search cards"
                placeholder="Search cards…"
                bind:value={query}
                oninput={() => (inspected = undefined)}
              />
            </label>
            <span role="status">
              Cards: {matches.length}{query.trim() ? ` / ${pool.length}` : ""}
            </span>
          </div>
        {/if}
        {#if matches.length}
          <div class="table-scroll">
            <!-- svelte-ignore a11y_no_redundant_roles (Preserve table roles when mobile CSS changes display.) -->
            <table role="table" aria-label="Vocabulary">
              <thead>
                <tr>
                  <th scope="col">Front</th>
                  <th scope="col">Back</th>
                  {#if !selected}<th scope="col" class="deck-cell"> Deck </th>{/if}
                  <th scope="col" class="status-cell"> Status </th>
                </tr>
              </thead>
              <!-- svelte-ignore a11y_no_redundant_roles (Preserve table roles when mobile CSS changes display.) -->
              <tbody role="rowgroup">
                {#each matches as item (item.card.id)}
                  <!-- svelte-ignore a11y_no_redundant_roles (Preserve table roles when mobile CSS changes display.) -->
                  <tr role="row" class={{ active: item.card.id === inspected }}>
                    <td role="cell">
                      <button
                        class="card-title"
                        aria-expanded={item.card.id === inspected}
                        data-card-id={item.card.id}
                        title={item.card.front}
                        onclick={() => inspect(item.card.id)}
                      >
                        {item.card.front}
                      </button>
                    </td>
                    <td role="cell" class="translation"><span>{item.card.back}</span></td>
                    {#if !selected}<td role="cell" class="deck-cell">
                        <span>{deckNames.get(item.card.deck)}</span>
                      </td>{/if}
                    <td
                      role="cell"
                      class={["status-cell", { due: item.state && +item.state.dueAt <= now }]}
                    >
                      {status(item)}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {:else}
          <p class="empty">
            {query.trim() ? "No matching cards." : lib.decks.length ? "No cards." : "No decks."}
          </p>
        {/if}
      </section>

      {#if detail}
        <aside class="inspector" aria-label="Card details" tabindex="-1">
          <header class="inspector-toolbar">
            <button class="quiet inspector-back" onclick={closeInspector}>
              {@render icon("back")}
              Back to cards
            </button>
            <span>Card details</span>
            <div class="actions">
              <button onclick={() => editor(detail?.card)}>
                {@render icon("edit")}
                Edit
              </button>
              <button
                class="quiet icon inspector-close"
                aria-label="Close details"
                title="Close details"
                onclick={closeInspector}
              >
                {@render icon("close")}
              </button>
            </div>
          </header>
          <div class="inspector-body">
            <h2 tabindex="-1">{detail.card.front}</h2>
            <div class="definition"><CardMarkdown source={detail.card.back} /></div>
            <dl class="facts">
              <dt>Deck</dt>
              <dd>{deckNames.get(detail.card.deck)}</dd>
              <dt>Status</dt>
              <dd>{status(detail)}</dd>
              {#if detail.state}
                <dt>Review due</dt>
                <dd>{detail.state.dueAt.toLocaleString()}</dd>
              {/if}
            </dl>
          </div>
        </aside>
      {/if}
    </div>
  {:else}
    <div class="single">
      <header class="screen-bar">
        <div class="wordmark">
          {#if screen === "study" && current}
            {deckNames.get(current.card.deck)}
          {:else}
            {@render icon("deck")} Flashcards
          {/if}
        </div>
        {#if !blocked && !discard && (screen === "deck" || screen === "edit" || screen === "study")}
          <button class="quiet" disabled={busy} onclick={leave}>
            {screen === "study" ? "End session" : "Cancel"}
          </button>
        {/if}
      </header>
      <div class="single-scroll">
        {#if error}<p class="problem notice" role="alert">{error}</p>{/if}
        {#if discard}
          <section class="sheet confirmation">
            <h1>
              {pending ? "Leave without confirming this answer?" : "Discard changes?"}
            </h1>
            <div class="actions">
              <button
                onclick={() => {
                  discard = false;
                  focus(pending ? ".retry" : "textarea");
                }}
              >
                Stay
              </button>
              <button
                onclick={() => {
                  list(selected, screen === "edit");
                  void refresh();
                }}
              >
                Leave
              </button>
            </div>
          </section>
        {:else if blocked}
          <section class="sheet">
            <button onclick={() => refresh()}>Reload</button>
          </section>
        {:else if lib === undefined}
          <p class="sheet" role="status">Reading decks…</p>
        {:else if !lib}
          <section class="sheet">
            <h1 tabindex="-1">Set up Flashcards</h1>
            <p>Set up once, on your first device. Cards and reviews are stored in Flashcards/.</p>
            <dl class="facts">
              <dt>Time zone</dt>
              <dd>{zone}</dd>
              <dt>New cards per deck per day</dt>
              <dd>20</dd>
            </dl>
            <button
              class="primary"
              disabled={busy}
              onclick={() => save(() => service.init(zone), newDeck)}
            >
              Set up Flashcards
            </button>
          </section>
        {:else if screen === "deck" || screen === "edit"}
          <form
            class="sheet editor"
            onsubmit={(e) => {
              e.preventDefault();
              if (screen === "deck") {
                void save(
                  async () => {
                    selected = await service.deck(name);
                  },
                  () => list(selected),
                );
              } else {
                const destination = editing?.deck ?? selected;
                if (destination)
                  void save(
                    () => service.card(destination, front, back, editing),
                    () => list(selected, true),
                  );
              }
            }}
          >
            <h1 tabindex="-1">
              {screen === "deck" ? "New deck" : editing ? "Edit card" : "New card"}
            </h1>
            {#if screen === "deck"}
              <label>
                Deck name
                <input bind:value={name} maxlength="160" required disabled={busy} />
              </label>
            {:else}
              <p>{deckNames.get(editing?.deck ?? selected ?? "")}</p>
              <label>
                Front
                <textarea bind:value={front} rows="3" maxlength="8000" required disabled={busy}
                ></textarea>
              </label>
              <label>
                Back
                <textarea bind:value={back} rows="4" maxlength="8000" required disabled={busy}
                ></textarea>
              </label>
            {/if}
            <button
              class="primary"
              disabled={busy || (screen === "deck" ? !name.trim() : !front.trim() || !back.trim())}
            >
              {screen === "deck" ? "Create deck" : "Save card"}
            </button>
          </form>
        {:else if screen === "study" && current}
          <section class="sheet practice">
            <p class="progress">
              {completed}
              answered · {ready.all.length}
              remaining
            </p>
            <div class="study" aria-live="polite">
              <h1>{current.card.front}</h1>
              {#if intervals.length}<p class="answer">{current.card.back}</p>{/if}
            </div>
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
                    aria-keyshortcuts={`${i + 1}`}
                    onclick={() => rate(grade)}
                  >
                    <span>{labels[grade]}</span><small>≈ {duration(intervals[i])}</small><kbd
                      aria-hidden="true"
                    >
                      {i + 1}
                    </kbd>
                  </button>
                {/each}
              </div>
            {:else}
              <button
                class="primary reveal"
                disabled={busy}
                aria-keyshortcuts="Space"
                onclick={reveal}
              >
                Show answer
                <kbd aria-hidden="true">Space</kbd>
              </button>
            {/if}
          </section>
        {:else if screen === "done"}
          <section class="sheet">
            <h1 tabindex="-1">Session complete</h1>
            <dl class="facts">
              <dt>Answers saved</dt>
              <dd>{completed}</dd>
              {#if next}<dt>Next review</dt>
                <dd>{next.toLocaleString()}</dd>{/if}
            </dl>
            <button class="primary" onclick={() => list(selected)}> Back to cards </button>
          </section>
        {/if}
      </div>
    </div>
  {/if}
</main>
