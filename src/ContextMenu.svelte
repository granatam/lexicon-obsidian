<script lang="ts">
  import type { Snippet } from "svelte";

  let { label, trigger, children }: { label: string; trigger: Snippet; children: Snippet } =
    $props();
  let disclosure: HTMLDetailsElement;

  function dismiss(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && !disclosure.contains(event.relatedTarget))
      disclosure.open = false;
  }
</script>

<details class="context-actions" bind:this={disclosure} onfocusout={dismiss}>
  <summary aria-label={label} title={label}>{@render trigger()}</summary>
  <div class="context-panel">{@render children()}</div>
</details>
