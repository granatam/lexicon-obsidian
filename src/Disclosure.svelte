<script lang="ts">
  import type { Snippet } from "svelte";

  let {
    expanded,
    class: name,
    id,
    children,
  }: {
    expanded: boolean;
    class?: string;
    id?: string;
    children: Snippet;
  } = $props();

  // Defer expensive lists and Markdown until first use, then keep them for reversals.
  let mounted = $state(false);
  $effect(() => {
    if (expanded) mounted = true;
  });
</script>

<div {id} class={["disclosure", name]} inert={!expanded}>
  <div>
    {#if mounted}{@render children()}{/if}
  </div>
</div>
