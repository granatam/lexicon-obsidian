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
  import { Platform } from "obsidian";
  import DialogContent, { dialogFooter } from "./DialogContent.svelte";

  function fitEditorViewport({ containerEl, contentEl }: Modal) {
    const viewport = containerEl.ownerDocument.defaultView?.visualViewport;
    function updateViewport() {
      if (!viewport) return;
      containerEl.style.setProperty("--editor-viewport-top", `${viewport.offsetTop}px`);
      containerEl.style.setProperty("--editor-viewport-left", `${viewport.offsetLeft}px`);
      containerEl.style.setProperty("--editor-viewport-width", `${viewport.width}px`);
      containerEl.style.setProperty("--editor-viewport-height", `${viewport.height}px`);
    }
    updateViewport();
    viewport?.addEventListener("resize", updateViewport);
    viewport?.addEventListener("scroll", updateViewport);

    // The host can resize the available area via CSS alone when the keyboard opens.
    const observer = new ResizeObserver(() => {
      const focused = contentEl.ownerDocument.activeElement;
      if (!focused?.matches("textarea, input, select") || !contentEl.contains(focused)) return;
      const body = contentEl.getBoundingClientRect();
      const field = focused.getBoundingClientRect();
      if (field.height > body.height) {
        if (field.top >= body.bottom || field.bottom <= body.top)
          contentEl.scrollTop += field.top - body.top;
      } else if (field.top < body.top) {
        contentEl.scrollTop += field.top - body.top;
      } else if (field.bottom > body.bottom) {
        contentEl.scrollTop += field.bottom - body.bottom;
      }
    });
    observer.observe(containerEl);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", updateViewport);
      viewport?.removeEventListener("scroll", updateViewport);
    };
  }

  let {
    app,
    title,
    dismiss,
    restoreFocus,
    fallbackFocus,
    variant,
    children,
  }: {
    app: App;
    title: string;
    dismiss: () => void;
    restoreFocus?: HTMLElement | null;
    fallbackFocus?: () => HTMLElement | null | undefined;
    variant?: "search" | "editor";
    children: Snippet;
  } = $props();
  const titleId = $props.id();
  let opened = $state.raw<Modal>();

  $effect(() => {
    if (!opened) return;
    const modal = opened;
    modal.containerEl.classList.toggle("lexicon-editor", variant === "editor");
    if (variant === "editor" && Platform.isMobile) return fitEditorViewport(modal);
  });

  $effect(() => {
    if (!opened) return;
    const modal = opened;
    modal.titleEl.textContent = title;
    if (!title || variant === "search") return;
    void tick().then(() => {
      const preferred = modal.contentEl.querySelector<HTMLElement>("[data-dialog-focus]");
      (preferred ?? modal.titleEl).focus();
    });
  });

  onMount(() => {
    const active =
      restoreFocus ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const trigger = active?.closest("details")?.querySelector("summary") ?? active;
    const modal = new LexiconModal(app, () => dismiss());
    modal.containerEl.classList.add("lexicon-dialog");
    if (variant === "search") {
      modal.containerEl.classList.add("lexicon-search");
      if (Platform.isPhone) modal.containerEl.classList.add("lexicon-search-fullscreen");
    }
    modal.modalEl.setAttribute("role", "dialog");
    modal.modalEl.setAttribute("aria-modal", "true");
    modal.modalEl.setAttribute("aria-labelledby", titleId);
    const header =
      modal.modalEl.querySelector<HTMLElement>(".modal-header") ??
      modal.modalEl.ownerDocument.createElement("div");
    header.classList.add("lexicon-dialog-header");
    modal.titleEl.id = titleId;
    modal.titleEl.setAttribute("role", "heading");
    modal.titleEl.setAttribute("aria-level", "2");
    modal.titleEl.tabIndex = -1;
    modal.titleEl.textContent = title;
    const nativeClose = modal.modalEl.querySelector<HTMLElement>(
      ".modal-header-button, .modal-close-button",
    );
    const close = nativeClose ?? modal.modalEl.ownerDocument.createElement("button");
    close.classList.add("lexicon-dialog-close");
    close.setAttribute("aria-label", "Close dialog");
    if (!nativeClose) {
      close.setAttribute("type", "button");
      close.textContent = "×";
      close.addEventListener("click", () => dismiss());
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
    header.append(modal.titleEl, close);
    modal.contentEl.before(header);
    const footer = modal.modalEl.ownerDocument.createElement("footer");
    footer.className = "pf lexicon-editor-footer";
    modal.contentEl.after(footer);
    const content = mount(DialogContent, {
      target: modal.contentEl,
      props: { children: Body },
      context: new Map([[dialogFooter, footer]]),
    });
    modal.modalEl.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        const popover = modal.contentEl.querySelector<HTMLElement>('[popover="auto"]');
        if (popover?.hidePopover && popover.matches(":popover-open")) {
          event.preventDefault();
          popover.hidePopover();
        }
      }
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
    // Keep search focus in the opening tap so iOS can show the keyboard.
    if (variant === "search")
      modal.contentEl.querySelector<HTMLElement>("[data-dialog-focus]")?.focus({
        preventScroll: true,
      });
    opened = modal;
    return () => {
      void unmount(content);
      modal.dispose();
    };
  });
</script>

{#snippet Body()}
  <div class="pf dialog-body">
    {@render children()}
  </div>
{/snippet}
