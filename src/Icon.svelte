<script lang="ts">
  let {
    name,
  }: {
    name:
      | "home"
      | "catalog"
      | "language"
      | "settings"
      | "deck"
      | "add"
      | "search"
      | "close"
      | "back"
      | "edit"
      | "sidebar"
      | "more"
      | "check"
      | "chevron"
      | "undo"
      | "sparkles"
      | "file-up"
      | "info"
      | "folder"
      | "arrow-down-up"
      | "sliders-horizontal"
      | "play"
      | "trash"
      | "flame";
  } = $props();
</script>

<svg
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.7"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name === "trash"}
    <path
      d="M3 6h18m-2 0v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6m3 0V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m-6 4v7m4-7v7"
    />
  {:else if name === "arrow-down-up"}
    <path d="m3 16 4 4 4-4M7 20V4m14 4-4-4-4 4m4-4v16" />
  {:else if name === "sliders-horizontal"}
    <path d="M21 4h-7m-4 0H3m18 8h-9m-4 0H3m18 8h-5m-4 0H3m11-18v4m-6 4v4m8 4v4" />
  {:else if name === "sparkles"}
    <path d="M12 3 14.4 9.6 21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4L12 3Z" />
    <path d="M19 3v4m-2-2h4" />
  {:else if name === "file-up"}
    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6" />
    <path d="M12 18v-6m-3 3 3-3 3 3" />
  {:else if name === "info"}
    <circle cx="12" cy="12" r="9" /><path d="M12 11v5m0-8h.01" />
  {:else if name === "folder"}
    <path
      d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.6-.8l-.9-1.2A2 2 0 0 0 8 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
    />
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
  {:else if name === "play"}
    <path d="m8 5 11 7-11 7z" />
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
    <circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />
  {/if}
</svg>
