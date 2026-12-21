<script lang="ts">
  import { renderCardMarkdown } from "./card-markdown";

  let { source }: { source: string } = $props();
  let target = $state<HTMLElement>();
  $effect(() => {
    if (target) renderCardMarkdown(target, source);
  });
</script>

<div class="card-markdown" bind:this={target}></div>
