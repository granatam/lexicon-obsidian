<script lang="ts">
  import { setTooltip } from "obsidian";
  import type { ComponentProps, Snippet } from "svelte";
  import { anchored } from "./popover";
  import Icon from "./Icon.svelte";
  let open = $state(false);

  let {
    label,
    icon = "more",
    active = false,
    children,
  }: {
    label: string;
    icon?: ComponentProps<typeof Icon>["name"];
    active?: boolean;
    children: Snippet<[close: () => void]>;
  } = $props();
  let disclosure: HTMLDetailsElement;
  let trigger: HTMLElement;

  function close() {
    disclosure.open = false;
    trigger.focus({ preventScroll: true });
  }

  function dismiss(event: FocusEvent) {
    if (event.relatedTarget instanceof Node && !disclosure.contains(event.relatedTarget))
      disclosure.open = false;
  }
</script>

<details class="context-actions" bind:this={disclosure} bind:open onfocusout={dismiss}>
  <summary
    bind:this={trigger}
    class={{ active }}
    aria-label={label}
    {@attach (element) => setTooltip(element, label)}
  >
    <Icon name={icon} />
  </summary>
  {#if open}<div class="context-panel" {@attach anchored}>{@render children(close)}</div>{/if}
</details>
