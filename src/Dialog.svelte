<script module lang="ts">
  import { Modal, type App } from "obsidian";

  class LexiconModal extends Modal {
    dismiss: () => void;
    constructor(app: App, dismiss: () => void) {
      super(app);
      this.dismiss = dismiss;
    }
    override close() {
      this.dismiss();
    }
    dispose() {
      super.close();
    }
  }
</script>

<script lang="ts">
  import { mount, onMount, tick, unmount, type Snippet } from "svelte";
  import DialogContent from "./DialogContent.svelte";

  let {
    app,
    title,
    dismiss,
    restoreFocus,
    fallbackFocus,
    children,
  }: {
    app: App;
    title: string;
    dismiss: () => void;
    restoreFocus?: HTMLElement | null;
    fallbackFocus?: () => HTMLElement | null | undefined;
    children: Snippet;
  } = $props();
  const titleId = $props.id();
  let opened = $state.raw<Modal>();

  $effect(() => {
    if (!opened || !title) return;
    const modal = opened;
    void tick().then(() => {
      const preferred = modal.contentEl.querySelector<HTMLElement>("[data-dialog-focus]");
      (preferred ?? modal.contentEl.querySelector<HTMLElement>("h2"))?.focus();
    });
  });

  onMount(() => {
    const active =
      restoreFocus ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const trigger = active?.closest("details")?.querySelector("summary") ?? active;
    const modal = new LexiconModal(app, () => dismiss());
    modal.containerEl.classList.add("lexicon-dialog");
    modal.modalEl.setAttribute("role", "dialog");
    modal.modalEl.setAttribute("aria-modal", "true");
    modal.modalEl.setAttribute("aria-labelledby", titleId);
    modal.titleEl.hidden = true;
    const nativeClose = modal.modalEl.querySelector<HTMLElement>(
      ".modal-header-button, .modal-close-button",
    );
    const close = nativeClose ?? modal.modalEl.ownerDocument.createElement("button");
    close.classList.add("lexicon-dialog-close");
    close.setAttribute("aria-label", "Close dialog");
    if (!nativeClose) {
      close.setAttribute("type", "button");
      close.classList.add("lexicon-dialog-close-fallback");
      close.textContent = "×";
      close.addEventListener("click", () => dismiss());
      modal.modalEl.prepend(close);
    } else if (close.tagName !== "BUTTON") {
      close.setAttribute("role", "button");
      close.setAttribute("tabindex", "0");
      close.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          dismiss();
        }
      });
    }
    const content = mount(DialogContent, { target: modal.contentEl, props: { children: Body } });
    modal.modalEl.addEventListener("keydown", (event) => {
      if (event.key !== "Tab") return;
      const stops = Array.from(
        modal.modalEl.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, summary, a[href], [tabindex="0"]',
        ),
      ).filter((el) => !el.matches(":disabled") && el.getClientRects().length);
      const current = stops.findIndex((stop) => stop === modal.modalEl.ownerDocument.activeElement);
      if ((event.shiftKey && current <= 0) || (!event.shiftKey && current === stops.length - 1)) {
        event.preventDefault();
        stops.at(event.shiftKey ? -1 : 0)?.focus();
      }
    });
    modal.onClose = () => {
      queueMicrotask(() => {
        if (trigger?.isConnected && trigger.getClientRects().length)
          trigger.focus({ preventScroll: true });
        else fallbackFocus?.()?.focus({ preventScroll: true });
      });
    };
    modal.open();
    opened = modal;
    return () => {
      void unmount(content);
      modal.dispose();
    };
  });
</script>

{#snippet Body()}
  <div class="pf dialog-body">
    <h2 id={titleId} tabindex="-1">{title}</h2>
    {@render children()}
  </div>
{/snippet}
