<script lang="ts">
  import type { Snippet } from "svelte";
  import { anchored } from "./popover";
  import Icon from "./Icon.svelte";
  let open = $state(false);

  let { label, children }: { label: string; children: Snippet } = $props();
  let disclosure: HTMLDetailsElement;

  function dismiss(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && !disclosure.contains(event.relatedTarget))
      disclosure.open = false;
  }
</script>

<details class="context-actions" bind:this={disclosure} bind:open onfocusout={dismiss}>
  <summary aria-label={label} title={label}><Icon name="more" /></summary>
  {#if open}<div class="context-panel" {@attach anchored}>{@render children()}</div>{/if}
</details>
