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

  function keyboard(event: KeyboardEvent) {
    if (event.key !== "Escape" || !disclosure.open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  $effect(() => {
    if (!open) return;
    const menu = disclosure;
    const doc = menu.ownerDocument;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    menu.addEventListener("keydown", keyboard);
    doc.addEventListener("pointerdown", dismissOutside);
    doc.addEventListener("focusin", dismissOutside);
    return () => {
      menu.removeEventListener("keydown", keyboard);
      doc.removeEventListener("pointerdown", dismissOutside);
      doc.removeEventListener("focusin", dismissOutside);
    };
  });
</script>

<details class="context-actions" bind:this={disclosure} bind:open>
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
