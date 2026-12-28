<script module lang="ts">
  export const dialogFooter = Symbol("dialog footer");
</script>

<script lang="ts">
  import type { Snippet } from "svelte";
  let { children }: { children: Snippet } = $props();
</script>

{@render children()}
