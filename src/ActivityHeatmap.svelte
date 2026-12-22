<script lang="ts">
  import {
    activityCalendar,
    activityLevelMaximums,
    activityStart,
    studyActivityCounts,
    type LanguageActivityReview,
  } from "./activity";

  interface Props {
    today: string;
    reviews: readonly LanguageActivityReview[];
    now: number;
    scope: "global" | { language: string; introduced: number; total: number };
  }

  let { today, reviews, now, scope }: Props = $props();
  const heading = $props.id();
  const locale = "en";
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: "UTC" });
  const monthFormat = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const numberFormat = new Intl.NumberFormat(locale);
  const weekdayWidth = 33;
  const cellGap = 3;
  const targetCellWidth = 14;
  let language = $derived(scope === "global" ? undefined : scope.language);
  let counts = $derived(studyActivityCounts(reviews, now, language));
  let width = $state(0);
  let weekCount = $derived(
    Math.min(52, Math.max(1, Math.floor((width - weekdayWidth) / (targetCellWidth + cellGap)))),
  );
  let start = $derived(activityStart(today, weekCount));
  let days = $derived(activityCalendar(start, today, counts));
  let months = $derived.by(() => {
    const starts = days.filter(({ date }) => date.endsWith("-01"));
    if (starts[0]?.week !== 1 && days[0]) starts.unshift(days[0]);
    return starts;
  });
  let lastWeekday = $derived(days.at(-1)?.weekday ?? 7);
  let focusedDate = $state("");
  let tabStop = $derived(focusedDate >= start && focusedDate <= today ? focusedDate : today);
  let grid = $state<HTMLDivElement>();

  $effect(() => {
    // Reset the keyboard entry point when the scope or local day changes.
    if (!grid) return;
    focusedDate = today;
  });

  const description = (date: string, count: number) =>
    `${dateFormat.format(new Date(date))} · ${numberFormat.format(count)} ${count === 1 ? "answer" : "answers"}`;

  function move(event: KeyboardEvent, index: number) {
    const positions: Record<string, number> = {
      ArrowLeft: index - 7,
      ArrowRight: index + 7,
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: days.length - 1,
    };
    const position = positions[event.key];
    if (typeof position !== "number") return;
    event.preventDefault();
    focusedDate = days[Math.max(0, Math.min(position, days.length - 1))].date;
    grid?.querySelector<HTMLElement>(`[data-date="${focusedDate}"]`)?.focus();
  }
</script>

<section class="activity" aria-labelledby={heading}>
  <div class="activity-header">
    <h2 id={heading}>Study activity</h2>
    <span>
      {scope === "global" ? "All languages · " : ""}Last {weekCount}
      {weekCount === 1 ? "week" : "weeks"}
    </span>
  </div>
  <p class="activity-summary">
    {#if scope === "global"}
      <strong>{numberFormat.format(counts.get(today) ?? 0)}</strong> answers today
    {:else}
      <strong>{numberFormat.format(scope.introduced)}</strong> of {numberFormat.format(scope.total)}
      words introduced
    {/if}
  </p>
  {#key language}
    <div
      class="activity-grid"
      style:--weeks={weekCount}
      style:--weekday-width={`${weekdayWidth}px`}
      style:--cell-gap={`${cellGap}px`}
      bind:clientWidth={null, (value) => requestAnimationFrame(() => (width = value ?? 0))}
      bind:this={grid}
    >
      {#each ["Mon", "Wed", "Fri"] as label, i (label)}
        <span class="activity-weekday" style:grid-row={i * 2 + 2} aria-hidden="true">
          {label}
        </span>
      {/each}
      {#each months as { date, week }, i (date)}
        {const nextWeek = $derived(months[i + 1]?.week ?? weekCount + 1)}
        <span
          class="activity-month"
          style:grid-column={`${week + 1} / span ${Math.min(3, nextWeek - week)}`}
          aria-hidden="true"
        >
          {monthFormat.format(new Date(date))}
        </span>
      {/each}
      {#each days as day, index (day.date)}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (Allow keyboard exploration of the chart without making days clickable.) -->
        <span
          role="img"
          class="activity-cell"
          data-date={day.date}
          data-chart-level={day.level}
          style:grid-row={day.weekday + 1}
          style:grid-column={day.week + 1}
          aria-label={description(day.date, day.count)}
          title={description(day.date, day.count)}
          tabindex={tabStop === day.date ? 0 : -1}
          onmousedown={(event) => event.preventDefault()}
          onkeydown={(event) => move(event, index)}
        ></span>
      {/each}
      {#each Array.from({ length: 7 - lastWeekday }, (_, i) => lastWeekday + i + 2) as row (row)}
        <span
          class="activity-future"
          style:grid-row={row}
          style:grid-column={weekCount + 1}
          aria-hidden="true"
        ></span>
      {/each}
    </div>
  {/key}
  <div class="activity-legend" role="group" aria-label="Answers per day">
    <span>Less</span>
    {#each activityLevelMaximums as maximum, level (maximum)}
      <i data-chart-level={level} aria-hidden="true"></i>
    {/each}
    <span>More</span>
  </div>
</section>
